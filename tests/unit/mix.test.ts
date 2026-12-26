import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {SOUND_SECONDS, computeTimeline} from '../../skills/video-maker/assets/template/src/timeline';
import {makesSound, mixAudio} from '../../skills/video-maker/assets/template/tools/mix';
import type {ClipShot, Project} from '../../skills/video-maker/assets/template/src/types';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-mix-'));
const ffmpeg = (...args: string[]) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-y', ...args], {encoding: 'utf-8'});
  assert.equal(r.status, 0, r.stderr);
  return r.stderr;
};

/** When the sound starts, in seconds, in the mix of a scene with this shot. */
async function onset(shot: Omit<ClipShot, 'clip'>): Promise<number> {
  const project = {
    version: 1, title: 'T', format: {width: 320, height: 180, fps: 30}, originalAudio: 1,
    scenes: [{id: 'a', name: 'A', mode: 'free', shots: [{clip: 'clips/late.mp4', ...shot}]}],
  } as Project;
  const output = path.join(root, 'mix.flac');
  await mixAudio(root, project, computeTimeline(project), output, {});
  return Number(ffmpeg('-i', output, '-af', 'silencedetect=n=-50dB:d=0.2', '-f', 'null', '-').match(/silence_end: ([\d.]+)/)?.[1] ?? 0);
}

test('the sound of a clip keeps its place', async () => {
  fs.mkdirSync(path.join(root, 'public', 'clips'), {recursive: true});
  // phones do this: the sound track starts later than the picture
  ffmpeg('-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30:d=4', '-itsoffset', '1', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-map', '0:v', '-map', '1:a', '-pix_fmt', 'yuv420p', path.join(root, 'public', 'clips', 'late.mp4'));
  const near = (value: number, expected: number) => assert.ok(Math.abs(value - expected) < 0.12, `${value} s instead of ${expected} s`);
  near(await onset({start: 0, end: 4}), 1);
  near(await onset({start: 0.5, end: 4}), 0.5);
  near(await onset({start: 0, end: 4, speed: 0.4}), 2.5);
});

test('an image shot is silent even with original audio enabled', async () => {
  const project: Project = {
    version: 1, title: 'T', format: {width: 320, height: 180, fps: 30}, originalAudio: 1,
    scenes: [{id: 'a', name: 'A', shots: [{image: 'images/photo.jpg', duration: 1}]}],
  };
  const timeline = computeTimeline(project);
  assert.equal(makesSound(root, project, timeline), false);
  const output = path.join(root, 'silent.flac');
  const result = await mixAudio(root, project, timeline, output);
  assert.equal(result.seconds, 1);
  assert.match(ffmpeg('-i', output, '-af', 'silencedetect=n=-60dB:d=0.1', '-f', 'null', '-'), /silence_duration: 1\b/);
});

test('the timeline knows the real length of the library effects', () => {
  const folder = path.join(__dirname, '..', '..', 'skills', 'video-maker', 'assets', 'template', 'public', 'sfx');
  const seconds = (file: string) => {
    const wav = fs.readFileSync(path.join(folder, file));
    return wav.readUInt32LE(wav.indexOf('data') + 4) / wav.readUInt32LE(28); // bytes of sound / bytes per second
  };
  const real = Object.fromEntries(fs.readdirSync(folder).filter((f) => f.endsWith('.wav')).map((f) => [path.parse(f).name, Math.round(seconds(f) * 100) / 100]));
  assert.deepEqual({...SOUND_SECONDS}, real);
});
