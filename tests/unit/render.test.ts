import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {computeTimeline} from '../../skills/video-maker/assets/template/src/timeline';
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
