import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {computeTimeline} from '../../skills/video-maker/assets/template/src/timeline';
import {mixAudio} from '../../skills/video-maker/assets/template/tools/mix';
import type {Project, Shot} from '../../skills/video-maker/assets/template/src/types';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-mix-'));
const ffmpeg = (...args: string[]) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-y', ...args], {encoding: 'utf-8'});
  assert.equal(r.status, 0, r.stderr);
  return r.stderr;
};

/** When the sound starts, in seconds, in the mix of a scene with this shot. */
async function onset(shot: Omit<Shot, 'clip'>): Promise<number> {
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
