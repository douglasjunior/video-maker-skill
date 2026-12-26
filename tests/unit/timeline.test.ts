import assert from 'node:assert/strict';
import test from 'node:test';
import {computeTimeline, duckedVolume, estimateWords, findWord, joinSpeech, sceneCompositionId} from '../../skills/video-maker/assets/template/src/timeline';
import type {Project, Scene} from '../../skills/video-maker/assets/template/src/types';

const FPS = 30;
const project = (...scenes: Partial<Scene>[]): Project => ({
  version: 1, title: 'Test', format: {width: 1920, height: 1080, fps: FPS},
  scenes: scenes.map((s, i) => ({id: `s${i}`, name: `S${i}`, shots: [], ...s})),
});
const spoken = (text: string, duration: number) => ({text, generatedText: text, file: 'narration/x.mp3', duration, words: estimateWords(text, duration)});

test('a scene without narration lasts as long as its shots at their speed', () => {
  const [scene] = computeTimeline(project({shots: [{clip: 'clips/a.mp4', start: 2, end: 8, speed: 2}, {clip: 'clips/a.mp4', start: 0, end: 1}]})).scenes;
  assert.equal(scene.frames, 4 * FPS);
});

test('a scene with narration lasts as long as the speech plus the pads', () => {
  const narration = {...spoken('one two three', 5), padBefore: 0.2, padAfter: 0.3};
  for (const mode of ['speedup', 'cut'] as const) {
    const [scene] = computeTimeline(project({mode, shots: [{clip: 'clips/a.mp4', start: 0, end: 20}], narration})).scenes;
    assert.equal(scene.frames, 5.5 * FPS, mode);
  }
});

test('in "cut" mode a shot can start on a spoken word', () => {
  const narration = spoken('first comes this and second comes that', 8);
  const [scene] = computeTimeline(project({mode: 'cut', narration, shots: [{clip: 'clips/a.mp4', start: 0, end: 20}, {clip: 'clips/b.mp4', start: 0, end: 20, onWord: 'second'}]})).scenes;
  const word = scene.words.find((w) => w.t === 'second')!;
  const cut = scene.shots[1].from / FPS;
  assert.ok(cut <= word.s && word.s - cut < 0.2, `cut at ${cut}, word at ${word.s}`);
});

test('words are found without accents or case, by prefix, by phrase and in any alphabet', () => {
  assert.equal(findWord(estimateWords('Olha a Bateria, já está pronta', 3), 'bateria'), 2);
  assert.equal(findWord(estimateWords('Olha a bateria já está pronta', 3), 'ja esta'), 3);
  assert.equal(findWord(estimateWords('we measured it twice', 3), 'measure'), 1);
  assert.equal(findWord(estimateWords('это новая батарея', 3), 'Батарея'), 2);
  assert.equal(findWord(estimateWords('one two', 3), '???'), -1);
});

test('a word that is not in the narration becomes a warning', () => {
  const [scene] = computeTimeline(project({narration: spoken('one two', 2), overlays: [{type: 'infoText', text: 'x', onWord: 'seven'}]})).scenes;
  assert.ok(scene.warnings.some((w) => w.includes('seven')));
});

test('scenes have different composition ids even when their names collide', () => {
  const {scenes} = computeTimeline(project({id: 'a b'}, {id: 'a-b'}));
  const ids = scenes.map((s) => sceneCompositionId('', s));
  assert.equal(new Set(ids).size, 2);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]+$/);
});

test('the music does not come up in the short pauses of the speech', () => {
  const speech = joinSpeech([[0, 30], [60, 90], [300, 330]], FPS);
  assert.deepEqual(speech, [[0, 90], [300, 330]]);
  assert.equal(duckedVolume(45, speech, FPS, 0.25, 0.07, 0.5), 0.07);
  assert.equal(duckedVolume(200, speech, FPS, 0.25, 0.07, 0.5), 0.25);
});

test('a clip over the speech lasts what its footage has, muted', () => {
  const shots = [{clip: 'clips/talk.mp4', start: 0, end: 10, volume: 1}];
  const captions = [{t: 'the', s: 1.8, e: 2}, {t: 'switch', s: 2, e: 2.5}];
  const [scene] = computeTimeline(project({mode: 'free', shots, captions, overlays: [
    {type: 'clip', clip: 'clips/bench.mp4', start: 3, end: 9, speed: 2, onWord: 'switch'},
    {type: 'clip', clip: 'clips/bench.mp4', start: 0, end: 5, at: 8, duration: 3},
  ]})).scenes;
  const [first, second] = scene.overlays;
  assert.deepEqual([first.from, first.frames, first.shot?.initialCut, first.shot?.rate, first.shot?.volume], [2 * FPS, 3 * FPS, 3 * FPS, 2, 0]);
  assert.equal(second.frames, 2 * FPS);
  assert.deepEqual(scene.warnings, ['overlay 2 (clip): the scene ends 1 s before it does']);
});

test('a text that nobody can read, or drawn over another, is a warning', () => {
  const info = {type: 'infoText', text: 'x'} as const;
  const warnings = (...overlays: Scene['overlays'] & {}) => computeTimeline(project({mode: 'free', shots: [{clip: 'clips/a.mp4', start: 0, end: 10}], overlays})).scenes[0].warnings.join();
  assert.match(warnings({...info, at: 9.2}), /only 0.8 s on screen/);
  assert.match(warnings({...info, at: 1, duration: 4}, {...info, at: 3, duration: 4}), /overlay 2 \(infoText\) is drawn over overlay 1/);
  assert.equal(warnings({...info, at: 1, duration: 2}, {...info, at: 3, duration: 2}, {...info, at: 1, duration: 2, side: 'right'}), '');
});

const image = {image: 'images/diagram.png', duration: 2};
const clip = {clip: 'clips/demo.mp4', start: 3, end: 5};

test('an image contributes its natural length alongside a clip', () => {
  const tl = computeTimeline({...project({shots: [image, clip]}), originalAudio: 1});
  const [scene] = tl.scenes;
  assert.equal(scene.frames, 4 * FPS);
  assert.deepEqual(scene.shots.map(({from, frames, initialCut, rate, badge, volume}) => [from, frames, initialCut, rate, badge, volume]),
    [[0, 60, 0, 1, null, 0], [60, 60, 90, 1, null, 1]]);
  assert.deepEqual(scene.warnings, []);
});

test('the speedup factor shortens images without clip playback settings or warnings', () => {
  const narration = {...spoken('one', 1), padBefore: 0, padAfter: 0};
  const [scene] = computeTimeline(project({shots: [{...image, duration: 10}], narration})).scenes;
  assert.equal(scene.factor, 10);
  assert.deepEqual(scene.shots.map(({frames, rate, badge}) => [frames, rate, badge]), [[30, 1, null]]);
  assert.deepEqual(scene.warnings, []);

  const [mixed] = computeTimeline(project({shots: [image, clip], narration})).scenes;
  assert.equal(mixed.factor, 4);
  assert.deepEqual(mixed.shots.map(({frames, rate}) => [frames, rate]), [[15, 1], [15, 4]]);
});

test('an image stretches to a word in cut mode and a clip holds its last frame', () => {
  const narration = {...spoken('cut', 5), padBefore: 0, padAfter: 0, words: [{t: 'cut', s: 3.1, e: 4}]};
  const [still, video] = computeTimeline(project(
    {mode: 'cut', shots: [image, {...clip, onWord: 'cut'}], narration},
    {mode: 'cut', shots: [clip, {...image, onWord: 'cut'}], narration},
  )).scenes;
  const spans = (scene: typeof still) => scene.shots.map(({from, frames, frozen, frozenFrame}) => [from, frames, frozen, frozenFrame]);
  assert.deepEqual(spans(still), [[0, 90, false, 0], [90, 60, false, 0]]);
  assert.deepEqual(still.warnings, []);
  assert.deepEqual(spans(video), [[0, 60, false, 0], [60, 30, true, 59], [90, 60, false, 0]]);
  assert.match(video.warnings.join(), /shot 1: 1 s short of the word "cut"/);
});

test('an image lasts to narration end and a clip still freezes there', () => {
  const narration = {...spoken('one two', 3), padBefore: 0, padAfter: 0};
  for (const mode of ['speedup', 'cut', 'free'] as const) {
    const [still, video] = computeTimeline(project({mode, shots: [image], narration}, {mode, shots: [clip], narration})).scenes;
    assert.deepEqual(still.shots.map(({frames, frozen}) => [frames, frozen]), [[90, false]]);
    assert.deepEqual(still.warnings, []);
    assert.deepEqual(video.shots.map(({frames, frozen, frozenFrame}) => [frames, frozen, frozenFrame]), [[60, false, 0], [30, true, 59]]);
    assert.match(video.warnings.join(), /missing footage/);
  }
});

test('invalid image shots warn with original shot numbers and usable shots still render', () => {
  const shots = [
    {}, {...clip, ...image}, {image: image.image}, {...image, duration: 0},
    {...image, duration: Infinity}, {...image, duration: -1}, {...image, duration: NaN},
    {...image, start: 5, end: 6, speed: 20, displaySpeed: 20, volume: 1, cutout: 'cutouts/person.mp4', replaceBackground: '#111'},
  ] as unknown as Scene['shots'];
  const [scene] = computeTimeline(project({shots, overlays: [{type: 'impactWord', text: 'Test'}]})).scenes;
  assert.deepEqual(scene.shots.map(({index, rate, volume, badge}) => [index, rate, volume, badge]), [[7, 1, 0, null]]);
  assert.match(scene.warnings[0], /shot 1: specify exactly one/);
  assert.match(scene.warnings[1], /shot 2: specify exactly one/);
  for (let i = 2; i < 7; i++) assert.match(scene.warnings[i], new RegExp(`shot ${i + 1}: image needs a positive finite duration`));
  assert.match(scene.warnings[7], /shot 8: clip-only fields on an image: start, end, speed, displaySpeed, volume, cutout, replaceBackground/);
  assert.match(scene.warnings[8], /has no "cutout"/);
});
