/** Records the screen or one window on macOS, Windows and Linux (see HELP below). */
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {cli, fail, findExecutable, freeFile, isMain, mmss, numArg, projectRoot, readEnv, requireFfmpeg, run, safeName, setupConsole, spawnProcess, WINDOWS} from './common';
import {Obs} from './screen/obs';

const HELP = `usage: record_screen.ts [-h] [--name NAME] [--window TEXT] [--seconds N] [--fps N] [--no-sound]
                        [--exclude APPS] [--sound-device NAME] [--obs] [--min-free GB] [--list] [--stop]

Records to raw/<name>.mov|.mkv. If the capture falls, it goes on in <name>-2, <name>-3… and it stops by itself
before the disk fills up. Run it in the background, act on the screen, and finish with --stop.

  --list            open windows, to choose from
  --window TEXT     only the window whose app or title contains TEXT (safer: nothing else can appear)
  --seconds N       stops after N seconds (default: 1800, or until --stop)
  --stop            ends the recording running in this project and waits for the file to be closed
  --no-sound        without the sound of the computer
  --exclude APPS    macOS, whole screen: more apps to leave out, separated by commas
  --obs             records with OBS Studio, already open with its WebSocket server on
  --sound-device    Windows without OBS: DirectShow device that carries the sound ("Stereo Mix"…)

  node --import tsx tools/record_screen.ts --name demo --window "My App"
  node --import tsx tools/record_screen.ts --stop

What each system can do, and how to prepare it: docs/screen-recording.md
`;

/** Left out of whole-screen recordings on macOS: private by nature. */
const PRIVATE_APPS = ['notificationcenter', 'usernoti', 'whatsapp', 'telegram', 'signal', 'slack', 'discord', 'teams', 'com.apple.mail', 'outlook', 'mobilesms', 'facetime', '1password', 'bitwarden', 'keychain', 'passwords'];

type Options = {fps: number; sound: boolean; window: string; exclude: string[]; soundDevice?: string};
/** A way to record; `stop` is what makes it close the file properly. */
type Recorder = {name: string; extension: string; stop: 'q' | 'signal'; command: (file: string, seconds: number) => string[]};

const GB = 1024 ** 3;
const freeSpace = (folder: string) => {
  const {bavail, bsize} = fs.statfsSync(folder);
  return (bavail * bsize) / GB;
};

function macRecorder(): string {
  const source = path.join(import.meta.dirname, 'screen', 'macos.swift');
  const hash = crypto.createHash('sha1').update(fs.readFileSync(source)).digest('hex').slice(0, 10);
  const binary = path.join(os.homedir(), '.cache', 'video-maker', 'bin', `screen-recorder-${hash}`);
  if (fs.existsSync(binary)) return binary;
  if (parseInt(os.release(), 10) < 24) fail('recording needs macOS 15 or later. Use --obs (OBS Studio) on this one');
  if (run(['xcode-select', '-p'], {check: false}).code !== 0) fail("the recorder is compiled on this computer and needs Apple's command line tools: ask the user to run `xcode-select --install`, or use --obs");
  fs.mkdirSync(path.dirname(binary), {recursive: true});
  run(['swiftc', '-O', '-swift-version', '5', '-o', binary, source]);
  return binary;
}

/** Fastest H.264 encoder that really works here: recording must not slow down what is being recorded. */
function encoder(ffmpeg: string): string[] {
  const hardware = {h264_nvenc: ['-cq', '20'], h264_qsv: ['-global_quality', '20'], h264_amf: ['-rc', 'cqp', '-qp_i', '20', '-qp_p', '20']};
  for (const [name, quality] of Object.entries(hardware)) {
    const args = ['-c:v', name, ...quality];
    if (run([ffmpeg, '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:d=0.2', '-pix_fmt', 'yuv420p', ...args, '-f', 'null', '-'], {check: false}).code === 0) return args;
  }
  return ['-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '18'];
}

const EVEN = 'crop=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p';

function windowsRecorders(o: Options): Recorder[] {
  const {ffmpeg} = requireFfmpeg();
  const filters = run([ffmpeg, '-hide_banner', '-filters'], {check: false}).stdout;
  const sound = o.sound && o.soundDevice ? ['-f', 'dshow', '-i', `audio=${o.soundDevice}`] : [];
  if (o.sound && !o.soundDevice) console.log('⚠ recording WITHOUT the sound of the computer: ffmpeg cannot capture it on Windows. Use --obs or --sound-device');
  const coding = [...encoder(ffmpeg), ...(sound.length ? ['-c:a', 'aac', '-b:a', '256k'] : [])];
  const recorder = (name: string, video: string[]): Recorder => ({
    name, extension: '.mkv', stop: 'q',
    command: (file, seconds) => [ffmpeg, '-v', 'error', '-y', ...sound, ...video, ...coding, '-t', String(seconds), file],
  });
  const graph = (source: string) => ['-filter_complex', `${source},hwdownload,format=bgra,${EVEN}[v]`, '-map', '[v]', ...(sound.length ? ['-map', '0:a'] : [])];
  // Anything that is not a letter or a digit becomes ".", valid in the expression and free of ffmpeg's escaping rules.
  const title = `(?i)${o.window.replace(/[^\p{L}\p{N}]/gu, '.')}`;
  const gdi = (input: string) => recorder('gdigrab', ['-f', 'gdigrab', '-framerate', String(o.fps), '-i', input, '-vf', EVEN]);
  if (o.window) {
    return [
      ...(filters.includes(' gfxcapture ') ? [recorder('gfxcapture', graph(`gfxcapture=window_title='${title}':max_framerate=${o.fps}`))] : []),
      gdi(`title=${o.window}`), // needs the whole title
    ];
  }
  return [...(filters.includes(' ddagrab ') ? [recorder('ddagrab', graph(`ddagrab=framerate=${o.fps}`))] : []), gdi('desktop')];
}

function linuxRecorders(o: Options): Recorder[] {
  if (process.env.XDG_SESSION_TYPE === 'wayland' || process.env.WAYLAND_DISPLAY) {
    const found: Recorder[] = [];
    const gsr = findExecutable('gpu-screen-recorder');
    const wf = findExecutable('wf-recorder');
    const sound = o.sound ? ['-a', 'default_output'] : [];
    if (gsr) found.push({name: 'gpu-screen-recorder', extension: '.mkv', stop: 'signal', command: (file) => [gsr, '-w', 'portal', '-restore-portal-session', 'yes', '-f', String(o.fps), ...sound, '-o', file]});
    if (wf && !o.window) found.push({name: 'wf-recorder', extension: '.mkv', stop: 'signal', command: (file) => [wf, '-y', '-r', String(o.fps), ...(o.sound ? ['-a'] : []), '-f', file]});
    if (!found.length) fail('Wayland does not let ffmpeg see the screen. Ask the user to install gpu-screen-recorder (any desktop) or wf-recorder (Sway, Hyprland), or use --obs');
    return found;
  }
  const {ffmpeg} = requireFfmpeg();
  let id: string | undefined;
  if (o.window) {
    id = /Window id: (0x[0-9a-f]+)/.exec(run(['xwininfo', '-name', o.window], {check: false}).stdout)?.[1];
    if (!id) fail(`no window with the title "${o.window}" (the whole title; see --list)`);
  }
  const sound = o.sound ? ['-f', 'pulse', '-i', '@DEFAULT_MONITOR@'] : [];
  return [{
    name: 'x11grab', extension: '.mkv', stop: 'q',
    command: (file, seconds) => [
      ffmpeg, '-v', 'error', '-y', '-thread_queue_size', '512', '-f', 'x11grab', '-framerate', String(o.fps), ...(id ? ['-window_id', id] : []), '-i', process.env.DISPLAY ?? ':0', ...sound,
      '-vf', EVEN, ...encoder(ffmpeg), ...(o.sound ? ['-c:a', 'aac', '-b:a', '256k'] : []), '-t', String(seconds), file,
    ],
  }];
}

function recorders(o: Options): Recorder[] {
  if (WINDOWS) return windowsRecorders(o);
  if (process.platform !== 'darwin') return linuxRecorders(o);
  const binary = macRecorder();
  return [{name: 'ScreenCaptureKit', extension: '.mov', stop: 'signal', command: (file, seconds) => [binary, file, String(seconds), String(o.fps), o.sound ? '1' : '0', o.window, ...PRIVATE_APPS, ...o.exclude]}];
}

function listWindows(): string {
  if (process.platform === 'darwin') return run([macRecorder(), '--list']).stdout;
  if (WINDOWS) return run(['powershell', '-NoProfile', '-Command', 'Get-Process | Where-Object MainWindowTitle | ForEach-Object MainWindowTitle']).stdout;
  if (!findExecutable('wmctrl')) fail('listing windows needs wmctrl (X11). On Wayland the system itself asks which window to share');
  return run(['wmctrl', '-l']).stdout.replace(/^\S+\s+\S+\s+\S+\s/gm, '');
}

type Limits = {end: number; minFree: number; folder: string; stopFile: string};
const reasonToStop = (l: Limits): string | null =>
  fs.existsSync(l.stopFile) ? 'stopped' : Date.now() >= l.end ? 'time is up' : freeSpace(l.folder) < l.minFree ? `less than ${l.minFree} GB free on the disk` : null;

async function recordParts(options: Recorder[], name: string, limits: Limits): Promise<string[]> {
  const files: string[] = [];
  let current = 0;
  for (let reason: string | null = null; !reason; ) {
    const {name: way, extension, stop, command} = options[current];
    const file = freeFile(limits.folder, name, extension);
    const started = Date.now();
    const child = spawnProcess(command(file, Math.ceil((limits.end - started) / 1000)), {stdio: ['pipe', 'ignore', 'pipe']});
    let error = '';
    child.stderr?.on('data', (d: Buffer) => (error = (error + d).slice(-1500)));
    child.stdin?.on('error', () => {}); // the recorder may have already left
    const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));
    let running = true;
    void exited.then(() => (running = false));
    console.log(`recording ${path.basename(file)} (${way})`);
    while (running && !(reason = reasonToStop(limits))) await Promise.race([exited, sleep(500)]);
    if (running) {
      if (stop === 'q') child.stdin?.write('q');
      else child.kill('SIGINT');
      await Promise.race([exited, sleep(20000)]);
      if (running) child.kill();
    }
    if (fs.existsSync(file) && fs.statSync(file).size > 0) files.push(file);
    if (reason) console.log(reason);
    else if (Date.now() - started < 4000) {
      // never got going: another way to record, if there is one
      console.log(`  ${way} did not start: ${error.trim().split('\n').pop() || 'no reason given'}`);
      if (++current === options.length) {
        if (!files.length) fail('no way of recording worked on this computer (docs/screen-recording.md)');
        console.log('⚠ the recording could not go on (was the window closed?). What was recorded until then is good');
        return files;
      }
    } else console.log(`  the capture fell after ${mmss((Date.now() - started) / 1000)}, going on in another file. ${error.trim().split('\n').pop() ?? ''}`);
  }
  return files;
}

async function recordWithObs(root: string, name: string, limits: Limits): Promise<string[]> {
  const obs = await Obs.connect(readEnv(root).OBS_WEBSOCKET_PASSWORD ?? '');
  await obs.request('StartRecord');
  console.log('recording (OBS, with the scene that is open in it)');
  let reason: string | null;
  while (!(reason = reasonToStop(limits))) {
    if (!obs.connected) fail('the connection with OBS was lost. What was recorded is in the folder of OBS (Settings > Output > Recording path); copy it to raw/');
    await sleep(500);
  }
  console.log(reason);
  const {outputPath} = await obs.request('StopRecord');
  obs.close();
  // OBS answers before the file is closed
  for (let size = -1; size !== fs.statSync(outputPath).size; await sleep(1000)) size = fs.statSync(outputPath).size;
  const file = freeFile(limits.folder, name, path.extname(outputPath));
  fs.copyFileSync(outputPath, file);
  console.log(`the original stays in ${outputPath}`);
  return [file];
}

async function main(): Promise<void> {
  setupConsole();
  const {values: a} = cli(HELP, {
    name: {type: 'string', default: 'screen'}, window: {type: 'string', default: ''}, seconds: {type: 'string'}, fps: {type: 'string'},
    'no-sound': {type: 'boolean'}, exclude: {type: 'string', default: ''}, 'sound-device': {type: 'string'}, obs: {type: 'boolean'},
    'min-free': {type: 'string'}, list: {type: 'boolean'}, stop: {type: 'boolean'},
  });
  if (a.list) return console.log(listWindows().trim());
  const root = projectRoot();
  const folder = path.join(root, 'raw');
  const state = path.join(root, 'output', '.recording');
  const stopFile = `${state}-stop`;
  if (a.stop) {
    if (!fs.existsSync(state)) fail('nothing is being recorded in this project');
    fs.writeFileSync(stopFile, '');
    for (let i = 0; i < 90 && fs.existsSync(state); i++) await sleep(500);
    if (fs.existsSync(state)) fail('the recording did not end. If its process is gone, delete output/.recording and output/.recording-stop');
    return console.log('stopped');
  }
  if (fs.existsSync(state)) fail('this project is already recording (finish with --stop). If that is not true, delete output/.recording');
  const minFree = numArg(a['min-free'], 10, '--min-free');
  if (freeSpace(folder) < minFree) fail(`only ${freeSpace(folder).toFixed(1)} GB free on the disk; at least ${minFree} are needed`);

  const limits: Limits = {end: Date.now() + numArg(a.seconds, 1800, '--seconds') * 1000, minFree, folder, stopFile};
  const name = safeName(a.name!);
  fs.mkdirSync(path.dirname(state), {recursive: true});
  fs.writeFileSync(state, String(process.pid));
  process.once('exit', () => [state, stopFile].forEach((f) => fs.rmSync(f, {force: true})));
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => fs.writeFileSync(stopFile, ''));

  const options: Options = {fps: numArg(a.fps, 60, '--fps', true), sound: !a['no-sound'], window: a.window!, exclude: a.exclude!.split(',').map((s) => s.trim()).filter(Boolean), soundDevice: a['sound-device']};
  const files = a.obs ? await recordWithObs(root, name, limits) : await recordParts(recorders(options), name, limits);
  for (const file of files) console.log(`${path.relative(process.cwd(), file)} (${(fs.statSync(file).size / 1e6).toFixed(1)} MB)`);
}

if (isMain(import.meta.url)) main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
