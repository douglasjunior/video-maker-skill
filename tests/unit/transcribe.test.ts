import assert from 'node:assert/strict';
import test from 'node:test';
import {matchStretches} from '../../skills/video-maker/assets/template/tools/transcribe';

const said = (text: string, stretches: [number, number][]) => matchStretches(text, stretches).map((x) => x.words.map((w) => w.t).join(' '));

test('known words go to the stretch of speech where they are said', () => {
  const text = 'Hi. Today I want to show you how I fixed my desk lamp. The switch was, um, the switch was broken. First, unplug it.';
  assert.deepEqual(said(text, [[0, 0.4], [0.65, 3.45], [6.24, 7.1], [7.33, 7.6], [7.86, 8.96], [17.77, 18.97]]), [
    'Hi.', 'Today I want to show you how I fixed my desk lamp.', 'The switch was,', 'um,', 'the switch was broken.', 'First, unplug it.',
  ]);
});

test('no word is lost and none goes back in time', () => {
  const text = Array.from({length: 300}, (_, i) => `word${i}${i % 9 === 8 ? '.' : ''}`).join(' ');
  for (const stretches of [[[0, 2]], [[0, 0.2], [1, 1.3], [5, 90]], Array.from({length: 60}, (_, i) => [i * 3, i * 3 + 2])] as [number, number][][]) {
    const words = matchStretches(text, stretches).flatMap((x) => x.words);
    assert.equal(words.map((w) => w.t).join(' '), text);
    assert.ok(words.every((w, i) => w.e >= w.s && (!i || w.s >= words[i - 1].s)));
  }
});
