/** Caption file, chapters and transcript of an edit (see HELP below). */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {type Timeline, computeTimeline, estimateWords} from '../src/timeline';
import type {Word} from '../src/types';
import {cli, editName, fail, isMain, mmss, projectRoot, readProject, safeName, setupConsole} from './common';
import {placeVoices} from './mix';
import {type Translation, readTranslation} from './translation';

const HELP = `usage: export_captions.ts [-h] [--edit FILE] [--lang LANG]

Writes to publish/, from the timings of the narration (or of the speech transcribed from the clips):

  <title>.<lang>.srt            captions to upload (up to 2 lines of 42 characters)
  <title>.<lang>.transcript.md  plain text, to write the title, the description and the translations from
  <title>.chapters.txt          chapter list for the description (scenes with "chapter" in project.json)

  node --import tsx tools/export_captions.ts
  node --import tsx tools/export_captions.ts --lang es     # captions of a translation, in time with the dub when there is one
`;

const LINE = 42; // characters
const MAX_SECONDS = 6;
const MIN_SECONDS = 0.9;
const PAUSE = 0.6; // s of silence that closes a caption
const MIN_CHAPTER = 10; // s, YouTube's rule

type Caption = {s: number; e: number; text: string};

const textOf = (words: Word[]) => words.map((w) => w.t).join(' ');
const endsSentence = (word: Word) => /[.!?…]["'”’)]*$/.test(word.t);

/** Breaks in two lines as even as possible. */
function twoLines(text: string): string {
  if (text.length <= LINE) return text;
  let best = -1;
  for (let i = text.indexOf(' '); i >= 0; i = text.indexOf(' ', i + 1)) {
    if (best < 0 || Math.abs(text.length / 2 - i) < Math.abs(text.length / 2 - best)) best = i;
  }
  return best < 0 ? text : `${text.slice(0, best)}\n${text.slice(best + 1)}`;
}

/** Groups words into captions: closes at the end of a sentence, at a pause, or when it no longer fits. */
export function captionsOf(words: Word[]): Caption[] {
  const groups: Word[][] = [];
  let current: Word[] = [];
  const flush = () => {
    if (current.length) groups.push(current);
    current = [];
  };
  for (const word of words) {
    const last = current[current.length - 1];
    // a line may end up a little longer than half: 2 × 42 characters, with some slack for the break
    if (last && (word.s - last.e > PAUSE || textOf([...current, word]).length > LINE * 2 - 6 || word.e - current[0].s > MAX_SECONDS)) {
      // better to break at the last comma than in the middle of a phrase
      const comma = current.findLastIndex((w) => /[,;:]$/.test(w.t));
      const rest = word.s - last.e <= PAUSE && comma >= current.length / 2 - 1 && comma < current.length - 1 ? current.splice(comma + 1) : [];
      flush();
      current = rest;
    }
    current.push(word);
    if (endsSentence(word) && textOf(current).length > LINE / 2) flush();
  }
  flush();
  return groups.map((group, i) => {
    const next = groups[i + 1]?.[0].s ?? Infinity;
    const s = group[0].s;
    return {s, e: Math.min(next, Math.max(group[group.length - 1].e + 0.15, s + MIN_SECONDS)), text: twoLines(textOf(group))};
  });
}

const stamp = (seconds: number): string => {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`;
};

/** Words of the whole video in absolute seconds, scene by scene. */
function spokenWords(root: string, timeline: Timeline, translation?: Translation): Word[] {
  const dubbed = translation && Object.values(translation.scenes).some((s) => s.file);
  const voices = dubbed ? placeVoices(root, timeline, translation) : [];
  const words: Word[] = [];
  let voice = 0;
  for (const sc of timeline.scenes) {
    const start = sc.start / timeline.fps;
    const translated = translation?.scenes[sc.scene.id];
    if (!translation) words.push(...sc.words.map((w) => ({t: w.t, s: w.s + start, e: w.e + start})));
    else if (dubbed && sc.narration && translated?.words) {
      const {start: from, tempo} = voices[voice++];
      words.push(...translated.words.map((w) => ({t: w.t, s: from + w.s / tempo, e: from + w.e / tempo})));
    } else if (translated?.text && sc.words.length) {
      // no dub: the translation occupies the time of the original speech
      const from = sc.words[0].s;
      const to = sc.words[sc.words.length - 1].e;
      words.push(...estimateWords(translated.text, to - from).map((w) => ({t: w.t, s: start + from + w.s, e: start + from + w.e})));
    } else if (sc.words.length) fail(`${sc.scene.id}: not translated yet in translations/${translation.language}.json`);
  }
  return words;
}

/** "00:00 Title" lines, or the reason why the platform would ignore them. */
export function chaptersOf(timeline: Timeline): {lines: string[]; problems: string[]} {
  const marks = timeline.scenes.filter((sc) => sc.scene.chapter).map((sc) => ({at: Math.floor(sc.start / timeline.fps), title: sc.scene.chapter!}));
  if (!marks.length) return {lines: [], problems: []};
  const problems: string[] = [];
  if (marks[0].at !== 0) problems.push('the first chapter must be at 00:00: give the first scene a "chapter"');
  if (marks.length < 3) problems.push('at least 3 chapters are needed');
  const end = timeline.total / timeline.fps;
  marks.forEach((m, i) => {
    if ((marks[i + 1]?.at ?? end) - m.at < MIN_CHAPTER) problems.push(`"${m.title}" is shorter than ${MIN_CHAPTER} s`);
  });
  const long = end >= 3600;
  const time = (s: number) => (long ? `${Math.floor(s / 3600)}:` : '') + `${String(Math.floor(s / 60) % (long ? 60 : Infinity)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  return {lines: marks.map((m) => `${time(m.at)} ${m.title}`), problems};
}

function main(): void {
  setupConsole();
  const {values: a} = cli(HELP, {lang: {type: 'string'}});
  const root = projectRoot();
  const project = readProject(root);
  const timeline = computeTimeline(project);
  const estimated = a.lang ? [] : timeline.scenes.filter((sc) => sc.narration?.estimated).map((sc) => sc.scene.id);
  if (estimated.length) fail(`narration not generated yet: ${estimated.join(', ')}. The timings would be a guess.`);

  const words = spokenWords(root, timeline, a.lang ? readTranslation(root, a.lang) : undefined);
  if (!words.length) fail('this edit has no speech: no narration and no transcribed captions');
  const captions = captionsOf(words);
  const folder = path.join(root, 'publish');
  fs.mkdirSync(folder, {recursive: true});
  const name = [safeName(project.title || 'video').toLowerCase(), editName(root)].filter(Boolean).join('-');
  const language = a.lang ?? project.narration?.language ?? 'en';
  const write = (file: string, content: string) => {
    fs.writeFileSync(path.join(folder, file), content);
    console.log(`publish/${file}`);
  };
  write(`${name}.${language}.srt`, captions.map((c, i) => `${i + 1}\n${stamp(c.s)} --> ${stamp(c.e)}\n${c.text}\n`).join('\n'));
  write(`${name}.${language}.transcript.md`, `${captions.map((c) => `[${mmss(c.s)}] ${c.text.replace('\n', ' ')}`).join('\n')}\n`);
  if (!a.lang) {
    const {lines, problems} = chaptersOf(timeline);
    if (lines.length) write(`${name}.chapters.txt`, `${lines.join('\n')}\n`);
    for (const p of problems) console.log(`⚠ chapters: ${p}`);
  }
}

if (isMain(import.meta.url)) main();
