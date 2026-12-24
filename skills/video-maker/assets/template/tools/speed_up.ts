/**
 * Timelapse of a segment (for speeds above 8×, which stall the browser preview). See HELP below.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  cli,
  fail,
  mediaDuration,
  numArg,
  parseTime,
  projectRoot,
  pyFixed,
  pyJsonDumps,
  pyRound,
  readProject,
  requireFfmpeg,
  requireInside,
  run,
  safeName,
  setupConsole,
} from './common';

const USAGE = 'usage: speed_up.ts [-h] (--speed SPEED | --duration DURATION) [--smooth] [--crf CRF] clip start end';
const HELP = `${USAGE}

Timelapse of a segment (for speeds above 8×, which stall the browser preview).

Writes public/timelapse/<clip>_<start>-<end>_<V>x.mp4 already sped up (no audio) and prints the shot
ready to paste into project.json, with "displaySpeed" so the badge shows the real value.

--smooth blends neighboring frames (tmix) before skipping: adds a motion blur that makes the
timelapse "smoother" (good for working hands; bad for text/fine detail).

Usage:
  node --import tsx tools/speed_up.ts clips/IMG_0007.mp4 120 480 --speed 20
  node --import tsx tools/speed_up.ts clips/IMG_0007.mp4 2:00 8:00 --duration 15 --smooth

positional arguments:
  clip                 e.g. clips/IMG_0007.mp4
  start
  end

options:
  -h, --help           show this help message and exit
  --speed SPEED        factor (e.g. 20)
  --duration DURATION  desired final duration in seconds (computes the factor)
  --smooth             motion blur (tmix)
  --crf CRF
`;

function usageError(msg: string): never {
  process.stderr.write(`${USAGE}\nspeed_up.ts: error: ${msg}\n`);
  process.exit(2);
}

function main(): void {
  setupConsole();
  const {values, positionals} = cli(
    HELP,
    {speed: {type: 'string'}, duration: {type: 'string'}, smooth: {type: 'boolean'}, crf: {type: 'string'}},
    process.argv.slice(2),
    true,
  );
  if (positionals.length < 3) usageError(`the following arguments are required: ${['clip', 'start', 'end'].slice(positionals.length).join(', ')}`);
  if (positionals.length > 3) usageError(`unrecognized arguments: ${positionals.slice(3).join(' ')}`);
  if (values.speed !== undefined && values.duration !== undefined) usageError('argument --duration: not allowed with argument --speed');
  if (values.speed === undefined && values.duration === undefined) usageError('one of the arguments --speed --duration is required');
  const speed = values.speed !== undefined ? numArg(values.speed, 0, '--speed') : undefined;
  const duration = values.duration !== undefined ? numArg(values.duration, 0, '--duration') : undefined;
  const crf = numArg(values.crf, 19, '--crf', true);
  const [clipArg, startArg, endArg] = positionals;

  const {ffmpeg: ff} = requireFfmpeg();
  const root = projectRoot();
  const fps = Math.trunc(readProject(root).format.fps);
  let rel = clipArg.replace(/\\/g, '/');
  if (rel.startsWith('public/')) rel = rel.slice('public/'.length);
  const source = requireInside(path.join(root, 'public', rel), path.join(root, 'public'), 'clip');
  if (!fs.existsSync(source) || !fs.statSync(source).isFile()) fail(`clip does not exist: public/${rel}`);
  const start = parseTime(startArg);
  const end = Math.min(parseTime(endArg), mediaDuration(source));
  if (end - start < 1) fail('segment too short (minimum 1 s)');
  const v = speed ? speed : (end - start) / (duration as number);
  if (!(v > 1)) fail('speed must be greater than 1');
  const filters: string[] = [];
  if (values.smooth) {
    const k = Math.max(2, Math.min(12, pyRound(v / 2)));
    filters.push(`tmix=frames=${k}`);
  }
  filters.push(`setpts=(PTS-STARTPTS)/${pyFixed(v, 6)}`, `fps=${fps}`, 'format=yuv420p');
  const folder = path.join(root, 'public', 'timelapse');
  fs.mkdirSync(folder, {recursive: true});
  const name = `${safeName(path.parse(source).name)}_${pyFixed(start, 0)}-${pyFixed(end, 0)}_${pyFixed(v, 0)}x${values.smooth ? '_smooth' : ''}.mp4`;
  const destination = path.join(folder, name);
  const tmp = path.join(folder, path.parse(name).name + '.partial.mp4');
  run([
    ff, '-hide_banner', '-loglevel', 'error', '-y', '-nostdin', '-ss', pyFixed(start, 3), '-to', pyFixed(end, 3), '-i', source,
    '-an', '-vf', filters.join(','), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf),
    '-g', String(fps), '-keyint_min', String(fps), '-sc_threshold', '0', '-movflags', '+faststart', tmp,
  ]);
  fs.renameSync(tmp, destination);
  const dur = pyRound(mediaDuration(destination), 3);
  const shot = {
    clip: `timelapse/${name}`,
    start: 0,
    end: dur,
    speed: 1,
    displaySpeed: pyRound(v, 1),
    note: `timelapse of ${rel} ${pyFixed(start, 1)}–${pyFixed(end, 1)}s`,
  };
  console.log(`${pyFixed(end - start, 1)}s → ${pyFixed(dur, 1)}s (${pyFixed(v, 1)}×)`);
  console.log(pyJsonDumps(shot));
}

try {
  main();
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
