import assert from 'node:assert/strict';
import test from 'node:test';
import {framingAtFrame} from '../../skills/video-maker/assets/template/src/framing';
import {computeTimeline} from '../../skills/video-maker/assets/template/src/timeline';
import type {ImageShot} from '../../skills/video-maker/assets/template/src/types';

const width = 1080;
const height = 1920;
const at = (shot: Partial<ImageShot>, frame = 0) => framingAtFrame(computeTimeline({
  version: 1, title: 'Test', format: {width, height, fps: 30},
  scenes: [{id: 's', name: 'Still', shots: [{image: 'images/test.jpg', duration: 0.3, ...shot}]}],
}).scenes[0].shots[0], frame);

const near = (actual: [number, number], expected: [number, number]) => {
  for (const i of [0, 1]) assert.ok(Math.abs(actual[i] - expected[i]) < 1e-8, `${actual} should be ${expected}`);
};

test('cover aligns the left, center and right of a landscape picture in a portrait frame', () => {
  for (const scale of [1, 1.2]) {
    for (const x of [0, 0.5, 1]) {
      const framing = at({zoom: {focus: [x, 0.5], from: scale}});
      assert.deepEqual(framing.objectPosition, [x, 0.5]);
      near(framing.point(x, 0.5, 1920, 1080, width, height), [x * width, height / 2]);
      near(framing.point(x + 0.1, 0.5, 1920, 1080, width, height), [x * width + (1920 * height / 1080) * 0.1 * scale, height / 2]);
    }
  }
});

test('focus and scale ease together over the allocated frames', () => {
  const pan: Partial<ImageShot> = {zoom: {from: 1, to: 1.2, focus: [0, 0.5], focusTo: [1, 0.5]}};
  assert.deepEqual(at(pan).focus, [0, 0.5]);
  assert.deepEqual(at(pan, 2).focus, [0.125, 0.5]);
  assert.equal(at(pan, 2).scale, 1.025);
  assert.deepEqual(at(pan, 4).focus, [0.5, 0.5]);
  assert.deepEqual(at(pan, 8).focus, [1, 0.5]);
  assert.equal(at(pan, 8).scale, 1.2);
});

test('screen focus undoes mirror before rotation and stays pinned while zooming', () => {
  const cases: {rotation: number; mirror?: boolean; position: [number, number]; corner: [number, number]}[] = [
    {rotation: 0, mirror: true, position: [1, 0], corner: [1, 0]},
    {rotation: 90, position: [0, 1], corner: [0, 1]},
    {rotation: 180, position: [1, 1], corner: [1, 1]},
    {rotation: 270, position: [1, 0], corner: [1, 0]},
    {rotation: 90, mirror: true, position: [0, 0], corner: [0, 0]},
    {rotation: 180, mirror: true, position: [0, 1], corner: [0, 1]},
    {rotation: 270, mirror: true, position: [1, 1], corner: [1, 1]},
  ];
  for (const {rotation, mirror, position, corner} of cases) {
    const framing = at({rotation, mirror, zoom: {from: 1.2, focus: [0, 0]}});
    assert.deepEqual(framing.objectPosition, position);
    near(framing.point(...corner, 1900, 1080, width, height), [0, 0]);
    const offCenter = at({rotation, mirror, zoom: {focus: [0.25, 0.75]}});
    const [px, py] = offCenter.objectPosition;
    near(offCenter.point(px, py, 1900, 1080, width, height), [270, 1440]);
  }
});

test('centred cover retains the existing crop and contain retains centred media', () => {
  near(at({zoom: {from: 1.2}}).point(0.25, 0.75, 1920, 1080, width, height), [-484, 1536]);
  const contain = at({fit: 'contain', zoom: {from: 1.2, focus: [0, 0.5]}});
  assert.deepEqual(contain.objectPosition, [0.5, 0.5]);
  near(contain.point(0.5, 0.5, 1920, 1080, width, height), [648, 960]);
  near(at({zoom: {from: 1.2, focus: [0.25, 0.75]}}).point(0.5, 0.5, width, height, width, height), [594, 864]);
});
