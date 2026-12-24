import assert from 'node:assert/strict';
import test from 'node:test';
import {estimateWords} from '../../skills/video-maker/assets/template/src/timeline';
import type {Timeline} from '../../skills/video-maker/assets/template/src/timeline';
import {captionsOf, chaptersOf} from '../../skills/video-maker/assets/template/tools/export_captions';
import {spokenText} from '../../skills/video-maker/assets/template/tools/generate_narration';
import {type Publication, problemsOf} from '../../skills/video-maker/assets/template/tools/publish_youtube';

const NOW = new Date('2027-01-01T12:00:00Z');
const ready: Publication = {
  video: 'output/x.mp4', title: 'Title', description: 'Description', tags: ['one', 'two words'], category: '28', language: 'en', privacy: 'private', publishAt: null,
  notifySubscribers: true, thumbnail: null, playlists: [], localizations: {}, madeForKids: false, containsSyntheticMedia: false, hasPaidPromotion: false,
};
const problems = (change: Partial<Publication>) => problemsOf({...ready, ...change}, NOW);

test('a complete publication has no problems', () => {
  assert.deepEqual(problems({}), []);
  assert.deepEqual(problems({publishAt: '2027-01-02T18:00:00-03:00'}), []);
});

test('the declarations of the owner are never assumed', () => {
  assert.equal(problems({madeForKids: null, containsSyntheticMedia: null, hasPaidPromotion: null}).length, 3);
});

test('limits of the platform', () => {
  assert.equal(problems({title: 'é'.repeat(100)}).length, 0);
  assert.equal(problems({title: 'x'.repeat(101)}).length, 1);
  assert.equal(problems({description: 'é'.repeat(2501)}).length, 1, 'the description is counted in bytes');
  assert.equal(problems({description: 'a <b>'}).length, 1);
  assert.equal(problems({tags: ['x'.repeat(501)]}).length, 1);
  assert.equal(problems({localizations: {es: {title: '', description: ''}}}).length, 1);
});

test('a schedule needs a time zone, a future date and a private video', () => {
  assert.equal(problems({publishAt: '2027-01-02T18:00:00'}).length, 1);
  assert.equal(problems({publishAt: '2026-01-02T18:00:00Z'}).length, 1);
  assert.equal(problems({publishAt: '2027-01-02T18:00:00Z', privacy: 'public'}).length, 1);
});

test('captions fit in two lines, in order, without losing words', () => {
  const text = 'This is a rather long sentence, with a comma in the middle, that will not fit in a single caption because it just keeps going on and on. A short one. And the last sentence of all comes here.';
  const captions = captionsOf(estimateWords(text, 14));
  assert.equal(captions.map((c) => c.text.replace('\n', ' ')).join(' '), text);
  captions.forEach((c, i) => {
    const lines = c.text.split('\n');
    assert.ok(lines.length <= 2 && lines.every((l) => l.length <= 46), c.text);
    assert.ok(c.e > c.s && (i === 0 || c.s >= captions[i - 1].e), `times of "${c.text}"`);
  });
});

test('chapters the platform would ignore are pointed out', () => {
  const timeline = (...starts: number[]) => ({fps: 30, total: 100 * 30, scenes: starts.map((s, i) => ({start: s * 30, scene: {chapter: `C${i}`}}))}) as unknown as Timeline;
  assert.deepEqual(chaptersOf(timeline(0, 30, 65)), {lines: ['00:00 C0', '00:30 C1', '01:05 C2'], problems: []});
  assert.equal(chaptersOf(timeline(5, 30, 65)).problems.length, 1);
  assert.equal(chaptersOf(timeline(0, 30)).problems.length, 1);
  assert.equal(chaptersOf(timeline(0, 5, 65)).problems.length, 1);
});

test('pronunciation changes only whole words', () => {
  assert.equal(spokenText('SQL is not SQLite. sql!', {SQL: 'sequel'}), 'sequel is not SQLite. sql!');
  assert.equal(spokenText('unchanged', undefined), 'unchanged');
});
