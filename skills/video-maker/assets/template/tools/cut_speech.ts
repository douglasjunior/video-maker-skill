/**
 * Talking-head video: cuts pauses and mistakes, picks the good take when you repeat a sentence.
 * (CLI help below describes the steps.)
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {
  createMissingEdit,
  editFile,
  fail,
  isMain,
  mediaDuration,
  mmss,
  normalize,
  parseTime,
  projectLanguage,
  projectRoot,
  pyFixed,
  pyRound,
  readJson,
  readProject,
  requireInside,
  safeName,
  saveJson,
  saveProject,
  setupConsole,
  takeMulti,
} from './common';
import {SequenceMatcher, silences, transcribe} from './transcribe';
import type {AsrWord} from './transcribe';

const HELP = `usage: cut_speech.ts [-h] [--limit LIMIT] [--pad PAD] [--shot {last,best}] [--similarity SIMILARITY]
                     [--fillers] [--noise NOISE] [--max-scene MAX_SCENE] [--prefix PREFIX] [--replace]
                     [--remove TEXT] [--keep TEXT] [--between START END]
                     [--dry-run] [--language LANGUAGE] [--model MODEL] [--engine ENGINE] [--download]
                     clips [clips ...]

Talking-head video: cuts pauses and mistakes, picks the good take when you repeat a sentence.

What it does, for each clip:
  1. Transcribes with the timing of each word (uses analysis/transcripts/<clip>.json if it already exists).
  2. Finds repeated sentences (text similarity between nearby sentences and restarts within a sentence)
     and keeps the LAST one (default) or the BEST one (--shot best: Whisper confidence, no hesitation).
  3. Removes hesitation sounds ("uh", "um", "er"); with --fillers also removes loose filler words
     ("like", "basically"…; per language, see FILLERS).
  4. Removes pauses longer than --limit seconds, leaving --pad (≈0.15 s) on each side.
     The edges are adjusted with ffmpeg's silencedetect (more precise than Whisper).
  5. Writes the shots to project.json (~30 s scenes, "free" mode), with the captions already on the new timing.
  6. Report of what was removed in analysis/cuts_<clip>.json.

The language (hesitation and filler lists, transcription) comes from --language, default
project.json narration.language or "en".

Usage:
  node --import tsx tools/cut_speech.ts clips/IMG_0042.mp4
  node --import tsx tools/cut_speech.ts clips/A.mp4 clips/B.mp4 --limit 0.5 --shot best --fillers --replace
  node --import tsx tools/cut_speech.ts clips/A.mp4 --dry-run        # only shows what it would do
  node --import tsx tools/cut_speech.ts clips/A.mp4 --remove "let me start again" --replace
  node --import tsx tools/cut_speech.ts clips/A.mp4 --between 1:10 1:45 --edit shorts/tip.json --replace

positional arguments:
  clips                 project clips, e.g. clips/IMG_0042.mp4

options:
  -h, --help            show this help message and exit
  --limit LIMIT         pauses longer than this (s) are cut. Default 0.5
  --pad PAD             breathing room left before/after speech (s)
  --shot {last,best}    which take to keep when a sentence is repeated
  --similarity SIMILARITY
                        0..1: how similar two sentences must be to count as a repetition
  --fillers             also removes loose filler words (en: 'like', 'basically'…; pt: 'tipo', 'né'…)
  --noise NOISE         level (dB) below which it is silence. Noisy room: -28
  --max-scene MAX_SCENE
                        target duration of each generated scene (s)
  --prefix PREFIX       prefix for the scene ids (default: clip name)
  --replace             deletes the project's current scenes before inserting
  --remove TEXT         also removes this passage: the first place where these words are said (can be repeated)
  --keep TEXT           keeps a passage that would be removed (can be repeated)
  --between START END   uses only this part of the clip (s or mm:ss), e.g. for a short
  --dry-run             only shows the report, does not touch project.json
  --language LANGUAGE   ISO 639-1 code (default: project.json narration.language or "en")
  --model MODEL
  --engine ENGINE
  --download            authorizes downloading the transcription model the first time — only after the user agrees
`;

// Hesitation sounds, always removed. Compared after normalize() (lowercase, no accents).
const HESITATIONS: Record<string, Set<string>> = {
  en: new Set(['uh', 'uhh', 'um', 'umm', 'uhm', 'er', 'erm', 'ah', 'ahh', 'hm', 'hmm', 'mm', 'mmm', 'eh']),
  pt: new Set(['ahn', 'ah', 'an', 'hum', 'hm', 'hmm', 'uh', 'uhm', 'eh', 'ehh', 'ee', 'ehm', 'aa', 'aaa', 'ãh', 'ã']),
};
// Words that count as hesitation only when they trail off ("é..." in Portuguese).
const TRAILING_HESITATIONS: Record<string, Set<string>> = {
  en: new Set(),
  pt: new Set(['e', 'ee']),
};
// Filler words (--fillers): only when loose (pause on both sides) or trailing off with an ellipsis.
const FILLERS: Record<string, Set<string>> = {
  en: new Set(['like', 'basically', 'literally', 'actually']),
  pt: new Set(['tipo', 'ne', 'sabe']),
};

type Options = {
  remove: string[];
  keep: string[];
  between?: [number, number];
  limit: number;
  pad: number;
  shot: 'last' | 'best';
  similarity: number;
  fillers: boolean;
  noise: number;
  maxScene: number;
  prefix?: string;
  replace: boolean;
  dryRun: boolean;
  language: string;
  model: string | null;
  engine: string;
  download: boolean;
};

type Word = AsrWord;
type Segment = [number, number, number[]];

function forLanguage(table: Record<string, Set<string>>, language: string): Set<string> {
  return table[(language || '').toLowerCase()] || table.en;
}

const endsSentence = (t: string) => /[.!?…]$/.test(t);
const trailsOff = (t: string) => t.endsWith('...') || t.endsWith('…');

/** Groups word indices into sentences (final punctuation or pause > 0.7 s). */
function sentencesOf(words: Word[]): number[][] {
  const sentences: number[][] = [];
  let current: number[] = [];
  words.forEach((w, k) => {
    current.push(k);
    const nxt = k + 1 < words.length ? words[k + 1] : null;
    if (endsSentence(w.t) || (nxt && nxt.s - w.e > 0.7)) {
      sentences.push(current);
      current = [];
    }
  });
  if (current.length) sentences.push(current);
  return sentences;
}

function tokens(words: Word[], idx: number[]): string[] {
  return idx.map((k) => normalize(words[k].t)).filter(Boolean);
}

function similar(a: string[], b: string[], threshold: number): boolean {
  if (!a.length || !b.length) return false;
  if (new SequenceMatcher(a, b).ratio() >= threshold) return true;
  // restart: a is the beginning of b ("so I grabbed the" → "so I grabbed the battery and…")
  let n = 0;
  while (n < Math.min(a.length, b.length) && a[n] === b[n]) n++;
  return n >= 3 && n / a.length >= 0.6;
}

function takeScore(words: Word[], idx: number[], longest: number, hesitations: Set<string>): number {
  const ps = idx.map((k) => words[k].p ?? 0.9);
  const conf = ps.length ? ps.reduce((x, y) => x + y, 0) / ps.length : 0;
  const hes = idx.filter((k) => hesitations.has(normalize(words[k].t)) || words[k].t.endsWith('...')).length;
  const complete = /[.!?]$/.test(words[idx[idx.length - 1]].t) && idx.length >= 0.7 * longest;
  return conf - 0.15 * hes + (complete ? 0.3 : 0);
}

/** Within a sentence: 'I connected the I connected the wire' → removes the 1st attempt. */
function internalRestarts(words: Word[], idx: number[]): Set<number> {
  const remove = new Set<number>();
  const tk = idx.map((k) => normalize(words[k].t));
  const n = 3;
  let i = 0;
  const same = (x: number, y: number) => {
    for (let q = 0; q < n; q++) if (tk[x + q] !== tk[y + q]) return false;
    return true;
  };
  while (i < tk.length) {
    let found = false;
    for (let j = i + n; j < Math.min(tk.length - n + 1, i + 13); j++) {
      if (same(i, j)) {
        for (const k of idx.slice(i, j)) remove.add(k);
        i = j;
        found = true;
        break;
      }
    }
    if (!found) i++;
  }
  return remove;
}

/** Where the user's words are said: the first place that still makes a difference. */
function passage(words: Word[], text: string, useful: (idx: number[]) => boolean, option: string): number[] {
  const said = words.flatMap((w, k) => normalize(w.t).split(' ').filter(Boolean).map((t) => ({t, k})));
  const wanted = normalize(text).split(' ').filter(Boolean);
  for (let i = 0; wanted.length && i + wanted.length <= said.length; i++) {
    if (!wanted.every((t, j) => said[i + j].t === t)) continue;
    const idx = [...new Set(said.slice(i, i + wanted.length).map(({k}) => k))];
    if (useful(idx)) return idx;
  }
  fail(`${option}: "${text}" was not found in the transcript (or nothing would change). Copy the words from analysis/transcripts/`);
}

function adjustEndEdge(t: number, sil: [number, number][]): number {
  for (const [a] of sil) if (t - 0.25 <= a && a <= t + 0.4) return a;
  return t;
}

function adjustStartEdge(t: number, sil: [number, number][]): number {
  for (const [, b] of sil) if (t - 0.4 <= b && b <= t + 0.25) return b;
  return t;
}

async function processClip(root: string, clipRel: string, a: Options): Promise<[any[], any]> {
  const clip = requireInside(path.join(root, 'public', clipRel), path.join(root, 'public'), 'clip');
  if (!fs.existsSync(clip) || !fs.statSync(clip).isFile()) fail(`clip does not exist: public/${clipRel}`);
  const hesitations = forLanguage(HESITATIONS, a.language);
  const trailing = forLanguage(TRAILING_HESITATIONS, a.language);
  const fillers = forLanguage(FILLERS, a.language);
  const stem = path.parse(clip).name;
  const trFile = path.join(root, 'analysis', 'transcripts', `${stem}.json`);
  let tr = readJson<any>(trFile, {});
  if (!tr.words || !tr.words.length) {
    console.log(`  transcribing ${clipRel}…`);
    tr = await transcribe(clip, a.language, a.model, a.engine, true, a.download);
    saveJson(trFile, tr);
  }
  const dur = mediaDuration(clip);
  const [first, last] = a.between ?? [0, dur];
  const words: Word[] = tr.words.filter((w: Word) => (w.s + w.e) / 2 >= first && (w.s + w.e) / 2 <= last).map((w: Word) => ({...w}));
  if (!words.length) fail(`${clipRel}: no words between ${mmss(first)} and ${mmss(last)}`);
  const removed = new Map<number, string>();

  // 1) repeated takes between nearby sentences
  const sentences = sentencesOf(words);
  const group = sentences.map((_, i) => i);
  const groupRoot = (x: number): number => {
    while (group[x] !== x) {
      group[x] = group[group[x]];
      x = group[x];
    }
    return x;
  };
  // compared without hesitations and restarts: "The switch was, um, the switch was broken." is the start of the next one
  const isHesitation = (k: number) => hesitations.has(normalize(words[k].t)) || (trailing.has(normalize(words[k].t)) && trailsOff(words[k].t));
  const tks = sentences.map((s) => {
    const clean = s.filter((k) => !isHesitation(k));
    const restarts = internalRestarts(words, clean);
    return tokens(words, clean.filter((k) => !restarts.has(k)));
  });
  for (let i = 0; i < sentences.length; i++) {
    for (let j = i + 1; j < Math.min(sentences.length, i + 5); j++) {
      if (words[sentences[j][0]].s - words[sentences[i][sentences[i].length - 1]].e > 25) break;
      if (similar(tks[i], tks[j], a.similarity)) group[groupRoot(i)] = groupRoot(j);
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < sentences.length; i++) {
    const r = groupRoot(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(i);
  }
  const textOf = (m: number) => sentences[m].map((k) => words[k].t).join(' ');
  const repeated: any[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    members.sort((x, y) => x - y);
    let keep: number;
    if (a.shot === 'best') {
      const longest = Math.max(...members.map((m) => sentences[m].length));
      const scores = members.map((m) => [pyRound(takeScore(words, sentences[m], longest, hesitations), 3), m] as [number, number]);
      // max by (score, index): ties go to the later take
      keep = scores.reduce((best, x) => (x[0] > best[0] || (x[0] === best[0] && x[1] > best[1]) ? x : best))[1];
    } else {
      keep = members[members.length - 1];
    }
    for (const m of members) {
      if (m !== keep) for (const k of sentences[m]) removed.set(k, `repeated take (kept the one at ${mmss(words[sentences[keep][0]].s)})`);
    }
    repeated.push({
      kept: {t: mmss(words[sentences[keep][0]].s), text: textOf(keep)},
      removed: members.filter((m) => m !== keep).map((m) => ({t: mmss(words[sentences[m][0]].s), text: textOf(m)})),
    });
  }

  // 2) restarts within the same sentence
  for (const s of sentences) {
    const alive = s.filter((k) => !removed.has(k));
    for (const k of internalRestarts(words, alive)) removed.set(k, 'restart within the sentence');
  }

  // 3) hesitations and filler words
  words.forEach((w, k) => {
    if (removed.has(k)) return;
    const n = normalize(w.t);
    const prev = k > 0 ? words[k - 1] : null;
    const nxt = k + 1 < words.length ? words[k + 1] : null;
    const loose = (!prev || w.s - prev.e > 0.25) && (!nxt || nxt.s - w.e > 0.25);
    if (isHesitation(k)) removed.set(k, 'hesitation');
    else if (a.fillers && fillers.has(n) && (loose || trailsOff(w.t))) removed.set(k, 'filler word');
  });

  // the user has the last word
  for (const text of a.remove) for (const k of passage(words, text, (idx) => idx.some((k) => !removed.has(k)), '--remove')) removed.set(k, 'asked to remove');
  for (const text of a.keep) for (const k of passage(words, text, (idx) => idx.some((k) => removed.has(k)), '--keep')) removed.delete(k);

  // 4) continuous runs of kept words, cutting long pauses
  const sil = silences(clip, a.noise);
  const kept = words.map((_, k) => k).filter((k) => !removed.has(k));
  if (!kept.length) fail(`${clipRel}: nothing left after the cuts — check the transcript`);
  const blocks: number[][] = [[kept[0]]];
  for (let q = 1; q < kept.length; q++) {
    const kPrev = kept[q - 1];
    const k = kept[q];
    const pause = words[k].s - words[kPrev].e;
    if (k !== kPrev + 1 || pause > a.limit) blocks.push([k]);
    else blocks[blocks.length - 1].push(k);
  }
  const segs: Segment[] = blocks.map((b) => {
    const start = adjustStartEdge(words[b[0]].s, sil) - a.pad;
    const end = adjustEndEdge(words[b[b.length - 1]].e, sil) + a.pad;
    return [Math.max(0, start), Math.min(dur, end), b];
  });
  for (let q = 0; q + 1 < segs.length; q++) {
    // no overlap between segments
    const s1 = segs[q];
    const s2 = segs[q + 1];
    if (s1[1] > s2[0]) {
      const mid = (words[s1[2][s1[2].length - 1]].e + words[s2[2][0]].s) / 2;
      s1[1] = Math.max(s1[0] + 0.05, Math.min(s1[1], mid));
      s2[0] = Math.max(s1[1], s2[0]);
    }
  }
  // merge continuous segments (the cut between them would remove nothing)
  const merged: Segment[] = [];
  for (const s of segs) {
    const last = merged[merged.length - 1];
    if (last && s[0] - last[1] < 0.04) {
      last[1] = s[1];
      last[2] = last[2].concat(s[2]);
    } else {
      merged.push(s);
    }
  }

  // 5) scenes of ~max_scene seconds, breaking at the end of a sentence
  const scenes: any[] = [];
  const prefix = a.prefix || safeName(stem).toLowerCase();
  let current: any = null;
  for (const [start, end, idx] of merged) {
    if (current === null || (current._dur >= a.maxScene && current._sentence_end)) {
      current = {id: `${prefix}-${scenes.length + 1}`, name: '', mode: 'free', shots: [], captions: [], _dur: 0, _sentence_end: false};
      scenes.push(current);
    }
    const o = current._dur;
    current.shots.push({clip: clipRel, start: pyRound(start, 3), end: pyRound(end, 3), volume: 1});
    for (const k of idx) {
      const w = words[k];
      current.captions.push({t: w.t, s: pyRound(o + w.s - start, 3), e: pyRound(o + Math.min(w.e, end) - start, 3)});
    }
    current._dur += end - start;
    current._sentence_end = endsSentence(words[idx[idx.length - 1]].t);
  }
  for (const c of scenes) {
    const first = c.captions.slice(0, 6).map((w: Word) => w.t).join(' ').replace(/[,.;:]+$/, '');
    c.name = `Speech: ${first}…`;
    delete c._dur;
    delete c._sentence_end;
  }

  const newTotal = merged.reduce((sum, s) => sum + (s[1] - s[0]), 0);
  const report = {
    clip: clipRel,
    original_duration: pyRound(Math.min(last, dur) - first, 2),
    final_duration: pyRound(newTotal, 2),
    savings: pyRound(Math.min(last, dur) - first - newTotal, 2),
    segments: merged.length,
    repeated_takes: repeated,
    removed_words: [...removed.entries()].sort((x, y) => x[0] - y[0]).map(([k, m]) => ({t: mmss(words[k].s), word: words[k].t, reason: m})),
    parameters: {limit: a.limit, pad: a.pad, shot: a.shot, fillers: a.fillers, language: a.language},
  };
  return [scenes, report];
}

function usageError(msg: string): never {
  process.stderr.write(HELP.split('\n\n')[0] + `\ncut_speech.ts: error: ${msg}\n`);
  process.exit(2);
}

function num(name: string, v: string | undefined, def: number): number {
  if (v === undefined) return def;
  if (!/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(v)) usageError(`argument --${name}: invalid float value: '${v}'`);
  return parseFloat(v);
}

/** argparse accepts `--noise -28`; parseArgs would take -28 for an option: join value options as `--noise=-28`. */
function joinValues(argv: string[], valueOptions: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    if (valueOptions.includes(argv[i]) && i + 1 < argv.length) out.push(`${argv[i]}=${argv[++i]}`);
    else out.push(argv[i]);
  }
  return out;
}

async function main(): Promise<void> {
  setupConsole();
  const between = takeMulti(process.argv.slice(2), '--between', 2);
  const valueOptions = ['remove', 'keep', 'limit', 'pad', 'shot', 'similarity', 'noise', 'max-scene', 'prefix', 'language', 'model', 'engine'].map((o) => `--${o}`);
  let parsed;
  try {
    parsed = parseArgs({
      args: joinValues(between.rest, valueOptions),
      allowPositionals: true,
      options: {
        help: {type: 'boolean', short: 'h'},
        remove: {type: 'string', multiple: true, default: []},
        keep: {type: 'string', multiple: true, default: []},
        limit: {type: 'string'},
        pad: {type: 'string'},
        shot: {type: 'string', default: 'last'},
        similarity: {type: 'string'},
        fillers: {type: 'boolean', default: false},
        noise: {type: 'string'},
        'max-scene': {type: 'string'},
        prefix: {type: 'string'},
        replace: {type: 'boolean', default: false},
        'dry-run': {type: 'boolean', default: false},
        language: {type: 'string'},
        model: {type: 'string'},
        engine: {type: 'string', default: 'auto'},
        download: {type: 'boolean', default: false},
      },
    });
  } catch (e) {
    usageError((e as Error).message);
  }
  const v = parsed.values;
  if (v.help) {
    process.stdout.write(HELP);
    return;
  }
  if (!parsed.positionals.length) usageError('the following arguments are required: clips');
  if (v.shot !== 'last' && v.shot !== 'best') usageError(`argument --shot: invalid choice: '${v.shot}' (choose from 'last', 'best')`);

  const root = projectRoot();
  const a: Options = {
    remove: v.remove!,
    keep: v.keep!,
    between: between.values ? [parseTime(between.values[0]), parseTime(between.values[1])] : undefined,
    limit: num('limit', v.limit, 0.5),
    pad: num('pad', v.pad, 0.15),
    shot: v.shot,
    similarity: num('similarity', v.similarity, 0.6),
    fillers: !!v.fillers,
    noise: num('noise', v.noise, -32),
    maxScene: num('max-scene', v['max-scene'], 30),
    prefix: v.prefix,
    replace: !!v.replace,
    dryRun: !!v['dry-run'],
    language: v.language || projectLanguage(root),
    model: v.model ?? null,
    engine: v.engine!,
    download: !!v.download,
  };
  const allScenes: any[] = [];
  for (const c of parsed.positionals) {
    let rel = c.replace(/\\/g, '/');
    if (rel.startsWith('public/')) rel = rel.slice('public/'.length);
    if (!rel.includes('/')) rel = `clips/${rel}`;
    console.log(`> ${rel}`);
    const [scenes, rep] = await processClip(root, rel, a);
    saveJson(path.join(root, 'analysis', `cuts_${path.parse(rel).name}.json`), rep);
    console.log(
      `  ${mmss(rep.original_duration)} → ${mmss(rep.final_duration)} (−${pyFixed(rep.savings, 1)}s), ${rep.segments} segments, ` +
        `${rep.repeated_takes.length} repeated sentence(s), ${rep.removed_words.length} word(s) removed`,
    );
    for (const r of rep.repeated_takes) {
      for (const x of r.removed) console.log(`    − [${x.t}] ${x.text}`);
      console.log(`    ✓ [${r.kept.t}] ${r.kept.text}`);
    }
    allScenes.push(...scenes);
  }
  if (a.dryRun) {
    console.log('(dry run: nothing was changed)');
    return;
  }
  createMissingEdit(root);
  const project = readProject(root) as any; // re-read now: it may have changed while processing
  const ids = new Set<string>(!a.replace ? (project.scenes || []).map((c: any) => c.id) : []);
  for (const c of allScenes) {
    const base = c.id;
    let n = 2;
    while (ids.has(c.id)) {
      c.id = `${base}-${n}`;
      n++;
    }
    ids.add(c.id);
  }
  project.scenes = a.replace ? allScenes : [...(project.scenes || []), ...allScenes];
  saveProject(root, project);
  console.log(`${allScenes.length} scene(s) written to ${path.relative(root, editFile(root))}. Run: node --import tsx tools/timeline.ts`);
}

if (isMain(import.meta.url)) {
  main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
}
