/**
 * Mixes the sound of an edit, apart from the picture (see HELP below).
 *
 * The picture is rendered muted (tools/render.ts) and this file is the only place where the final sound is made.
 * Changing a volume, a sound effect or a sentence takes seconds, and a dub reuses the same picture.
 */
import {type ChildProcess, spawn} from 'node:child_process';
import {once} from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {DUCK_RAMP, RISER_LEAD, computeTimeline, duckedVolume, joinSpeech} from '../src/timeline';
import type {Timeline} from '../src/timeline';
import type {Project} from '../src/types';
import {cli, editName, fail, ffprobe, isMain, mediaDuration, mmss, projectRoot, publicPath, readProject, requireFfmpeg, run, safeName, setupConsole} from './common';
import {type Translation, readTranslation} from './translation';

const HELP = `usage: mix.ts [-h] [--edit FILE] [--lang LANG] [--stems] [--output OUTPUT]

Mixes the sound of the edit: the clips' own sound, narration, effects and music, ducked under the voice and
normalized to -14 LUFS / -1.5 dBTP (project.json → "loudness"). tools/render.ts calls it by itself.

  node --import tsx tools/mix.ts                    # output/audio/<title>.flac, to listen to before rendering
  node --import tsx tools/mix.ts --stems            # also voice, clips, effects and music in separate files
  node --import tsx tools/mix.ts --lang en          # dub: translated narration over the same picture (.m4a)
  node --import tsx tools/mix.ts --edit shorts/battery.json

options:
  --lang LANG      narration from translations/LANG.json (tools/generate_narration.ts --lang LANG)
  --stems          one file per source, in output/audio/stems/
  --output OUTPUT
`;

export const SAMPLE_RATE = 48000;
const CHANNELS = 2;
/** Every narration file is brought to this loudness: takes and sessions differ by several dB. */
const VOICE_LUFS = -16;
const EDGE_FADE = 0.006; // s, avoids clicks where a sound starts or stops
const HEADROOM = 0.5; // the intermediate file is integer PCM: a hot sum must not clip before the normalization
const SILENT_LUFS = -50;
/** A dubbed sentence may be sped up this much before it sounds rushed. */
export const MAX_DUB_TEMPO = 1.12;
const DUB_TAIL = 0.15; // s of silence kept before the next scene
const WINDOW = SAMPLE_RATE * 5; // samples mixed at a time

const BUSES = ['voice', 'clips', 'effects', 'music'] as const;
type Bus = (typeof BUSES)[number];

/** A stretch of a file placed on the timeline. Times in seconds of the video. */
type Cue = {
  bus: Bus;
  file: string;
  start: number;
  duration: number;
  /** where to start inside the file, and how much faster it plays */
  offset?: number;
  rate?: number;
  /** filter that applies `rate` (default: atempo) */
  tempoFilter?: string;
  /** gain at a moment of the video */
  gain: (seconds: number) => number;
};

const at = (seconds: number) => Math.round(seconds * SAMPLE_RATE);

// ------------------------------------------------------------------ ffmpeg

const audioCache = new Map<string, boolean>();

function hasAudio(file: string): boolean {
  if (!audioCache.has(file)) audioCache.set(file, (ffprobe(file).streams ?? []).some((s: any) => s.codec_type === 'audio'));
  return audioCache.get(file)!;
}

/** atempo goes down to 0.5 at a time. */
function atempo(rate: number): string {
  const steps: number[] = [];
  for (; rate < 0.5; rate /= 0.5) steps.push(0.5);
  return [...steps, rate].map((r) => `atempo=${r}`).join(',');
}

/** Decodes a cue little by little to interleaved stereo at 48 kHz, so memory does not grow with the video. */
class Reader {
  private child: ChildProcess;
  private chunks: AsyncIterator<Buffer>;
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private errors = '';
  private closed: Promise<unknown[]>;

  constructor(private cue: Cue, skip: number) {
    const {ffmpeg} = requireFfmpeg();
    const {rate = 1, offset = 0} = cue;
    const args = ['-v', 'error', '-nostdin', '-ss', (offset + skip * rate).toFixed(6), '-i', cue.file, '-vn'];
    // async=1 puts back the silence of a sound that starts after the picture: raw samples have no timestamps
    args.push('-af', ['aresample=async=1:first_pts=0', ...(rate === 1 ? [] : [cue.tempoFilter ?? atempo(rate)])].join(','));
    args.push('-ac', String(CHANNELS), '-ar', String(SAMPLE_RATE), '-f', 'f32le', 'pipe:1');
    this.child = spawn(ffmpeg, args, {stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
    this.child.stderr!.on('data', (d: Buffer) => (this.errors = (this.errors + d).slice(-2000)));
    this.closed = once(this.child, 'close');
    this.chunks = this.child.stdout![Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  }

  /** Next `frames` samples per channel; silence after the end of the file. */
  async read(frames: number): Promise<Float32Array> {
    const want = frames * CHANNELS * 4;
    while (this.pendingBytes < want) {
      const {value, done} = await this.chunks.next();
      if (done) {
        const [code] = await this.closed;
        if (code !== 0) throw new Error(`could not decode ${path.basename(this.cue.file)}: ${this.errors.trim()}`);
        break;
      }
      this.pending.push(value);
      this.pendingBytes += value.length;
    }
    const all = Buffer.concat(this.pending);
    this.pending = [all.subarray(want)];
    this.pendingBytes = this.pending[0].length;
    const out = new Float32Array(frames * CHANNELS);
    Buffer.from(out.buffer).set(all.subarray(0, Math.min(want, all.length - (all.length % 4))));
    return out;
  }

  close(): void {
    this.child.stdout!.destroy();
    this.child.kill();
  }
}

export type Loudness = {integrated: number; truePeak: number};

/** Integrated loudness (LUFS) and true peak (dBTP) of a file; -Infinity when there is no measurable sound. */
export function measureLoudness(file: string): Loudness {
  const {ffmpeg} = requireFfmpeg();
  const {stderr} = run([ffmpeg, '-hide_banner', '-nostats', '-nostdin', '-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const last = (re: RegExp) => {
    const found = [...stderr.matchAll(re)].pop();
    const value = found ? parseFloat(found[1]) : NaN;
    return Number.isFinite(value) ? value : -Infinity;
  };
  return {integrated: last(/I:\s+(-?[\d.]+|-inf|nan) LUFS/g), truePeak: last(/Peak:\s+(-?[\d.]+|-inf|nan) dBFS/g)};
}

// ------------------------------------------------------------------ gains

const GAIN_STEP = SAMPLE_RATE / 100; // gains are evaluated every 10 ms and interpolated in between

/** Adds the samples to `out`, both starting at sample `position` of the video. */
function addWithGain(out: Float32Array, into: number, samples: Float32Array, position: number, cue: Cue): void {
  const first = at(cue.start);
  const last = at(cue.start + cue.duration);
  const fade = at(EDGE_FADE);
  const total = samples.length / CHANNELS;
  for (let block = 0; block < total; block += GAIN_STEP) {
    const g0 = cue.gain((position + block) / SAMPLE_RATE);
    const g1 = cue.gain((position + block + GAIN_STEP) / SAMPLE_RATE);
    const end = Math.min(total, block + GAIN_STEP);
    for (let n = block; n < end; n++) {
      const p = position + n;
      const edge = Math.min(1, (p - first) / fade, (last - p) / fade); // no click where a sound starts or stops
      const g = (g0 + ((g1 - g0) * (n - block)) / GAIN_STEP) * edge;
      for (let c = 0; c < CHANNELS; c++) out[(into + n) * CHANNELS + c] += samples[n * CHANNELS + c] * g;
    }
  }
}

// ------------------------------------------------------------------ narration (original or translated)

type Voice = {file: string; start: number; duration: number; tempo: number; volume: number};

/** Where each narration goes, in seconds of the video. Fails when a translated sentence does not fit its scene. */
export function placeVoices(root: string, timeline: Timeline, translation?: Translation): Voice[] {
  const voices: Voice[] = [];
  const problems: string[] = [];
  for (const sc of timeline.scenes) {
    const original = sc.scene.narration;
    if (!sc.narration || !original) {
      if (translation && sc.words.length) problems.push(`${sc.scene.id}: the speech is in the clip itself; it cannot be replaced without muting the scene`);
      continue;
    }
    const start = (sc.start + sc.narration.from) / timeline.fps;
    const volume = original.volume ?? 1;
    if (!translation) {
      if (original.file && !sc.narration.estimated) voices.push({file: publicPath(root, original.file), start, duration: sc.narration.frames / timeline.fps, tempo: 1, volume});
      continue;
    }
    const spoken = translation.scenes[sc.scene.id];
    if (!spoken?.file || !spoken.duration) {
      problems.push(`${sc.scene.id}: no ${translation.language} narration. ${spoken?.text ? 'Run' : 'Write its "text" in translations/ and run'} tools/generate_narration.ts --lang ${translation.language}`);
      continue;
    }
    const room = (sc.start + sc.frames) / timeline.fps - start - DUB_TAIL;
    const tempo = Math.max(1, spoken.duration / room);
    if (tempo > MAX_DUB_TEMPO) {
      const extra = Math.ceil(spoken.text.length * (1 - (room * MAX_DUB_TEMPO) / spoken.duration));
      problems.push(`${sc.scene.id}: ${spoken.duration.toFixed(1)} s of speech for ${room.toFixed(1)} s of scene; cut about ${extra} characters`);
    }
    voices.push({file: publicPath(root, spoken.file), start, duration: spoken.duration / tempo, tempo, volume});
  }
  if (problems.length) fail(`the ${translation?.language} narration does not fit yet:\n  ${problems.join('\n  ')}`);
  return voices;
}

let tempoFilter: string | undefined;

/** Time stretch that keeps the voice natural: rubberband when this ffmpeg has it, else atempo. */
function stretch(tempo: number): string {
  if (tempoFilter === undefined) {
    const {ffmpeg} = requireFfmpeg();
    tempoFilter = run([ffmpeg, '-hide_banner', '-filters']).stdout.includes(' rubberband ') ? 'rubberband' : 'atempo';
  }
  return tempoFilter === 'rubberband' ? `rubberband=tempo=${tempo.toFixed(4)}:formant=preserved:pitchq=quality` : `atempo=${tempo.toFixed(4)}`;
}

// ------------------------------------------------------------------ outputs

/** Writes a stream of samples to a FLAC file through ffmpeg. */
class Writer {
  private child: ChildProcess;
  private errors = '';
  private closed: Promise<unknown[]>;

  constructor(readonly file: string) {
    const {ffmpeg} = requireFfmpeg();
    fs.mkdirSync(path.dirname(file), {recursive: true});
    this.child = spawn(
      ffmpeg,
      ['-v', 'error', '-y', '-f', 'f32le', '-ac', String(CHANNELS), '-ar', String(SAMPLE_RATE), '-i', 'pipe:0', '-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', file],
      {stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true},
    );
    this.child.stderr!.on('data', (d: Buffer) => (this.errors = (this.errors + d).slice(-2000)));
    this.child.stdin!.on('error', () => {}); // the exit code below says what happened
    this.closed = once(this.child, 'close');
  }

  async write(samples: Float32Array): Promise<void> {
    if (!this.child.stdin!.write(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength))) {
      await Promise.race([once(this.child.stdin!, 'drain'), this.closed]);
    }
  }

  async close(): Promise<void> {
    this.child.stdin!.end();
    const [code] = await this.closed;
    if (code !== 0) throw new Error(`could not write ${this.file}: ${this.errors.trim()}`);
  }
}

/** Two-pass loudness normalization. Returns false when there is nothing to normalize. */
function normalize(input: string, output: string, project: Project): boolean {
  const {ffmpeg} = requireFfmpeg();
  const target = project.loudness?.target ?? -14;
  const peak = project.loudness?.truePeak ?? -1.5;
  const measured = measureLoudness(input).integrated;
  if (measured < SILENT_LUFS) {
    // raising near-silence to -14 LUFS would only amplify noise
    run([ffmpeg, '-v', 'error', '-y', '-i', input, '-af', `volume=${1 / HEADROOM}`, '-c:a', 'flac', output]);
    return false;
  }
  const base = `loudnorm=I=${target}:TP=${peak}:LRA=11`;
  const first = run([ffmpeg, '-hide_banner', '-nostats', '-i', input, '-af', `${base}:print_format=json`, '-f', 'null', '-']).stderr;
  const m = JSON.parse(first.slice(first.lastIndexOf('{'), first.lastIndexOf('}') + 1));
  const second = `${base}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
  // under 3 s loudnorm returns everything in one frame, too large for FLAC: asetnsamples splits it
  run([ffmpeg, '-v', 'error', '-y', '-i', input, '-af', `${second},aresample=${SAMPLE_RATE},asetnsamples=n=4096:p=0`, '-c:a', 'flac', '-sample_fmt', 's32', '-bits_per_raw_sample', '24', output]);
  return true;
}

// ------------------------------------------------------------------ mix

export type MixResult = {file: string; seconds: number; loudness: Loudness; stems: string[]};
export type MixOptions = {
  translation?: Translation;
  /** also writes one file per source here */
  stemsDir?: string;
  /** only this stretch, in frames (end not included) */
  range?: [number, number];
};

/** Everything that sounds in the video, in order of appearance. */
function soundsOf(root: string, project: Project, timeline: Timeline, voices: Voice[]): Cue[] {
  const {fps} = timeline;
  const length = timeline.total / fps;
  const cues: Cue[] = [];
  const narrated = voices.map((v): [number, number] => [v.start * fps, (v.start + v.duration) * fps]);
  const spoken = joinSpeech(narrated, fps);

  for (const v of voices) {
    const level = measureLoudness(v.file).integrated;
    const gain = Number.isFinite(level) ? 10 ** (Math.max(-12, Math.min(12, VOICE_LUFS - level)) / 20) * v.volume : v.volume;
    cues.push({bus: 'voice', file: v.file, start: v.start, duration: v.duration, rate: v.tempo, tempoFilter: stretch(v.tempo), gain: () => gain});
  }
  for (const sc of timeline.scenes) {
    const sceneStart = sc.start / fps;
    for (const shot of [...sc.shots, ...sc.overlays.flatMap((oc) => oc.shot ?? [])]) {
      if (!shot.shot.clip || shot.frozen || shot.volume <= 0) continue;
      const file = publicPath(root, shot.shot.clip);
      if (!hasAudio(file)) continue;
      cues.push({
        bus: 'clips',
        file,
        start: sceneStart + shot.from / fps,
        duration: shot.frames / fps,
        offset: shot.initialCut / fps,
        rate: shot.rate,
        gain: (s) => duckedVolume(s * fps, spoken, fps, shot.volume, shot.volumeUnderSpeech, DUCK_RAMP),
      });
    }
    for (const oc of sc.overlays) {
      const {sound, soundVolume = 0.6} = oc.overlay;
      if (!sound) continue;
      const file = publicPath(root, `sfx/${sound}.wav`);
      const lead = sound === 'riser' ? RISER_LEAD : 0; // the riser ends ON the moment
      for (const moment of oc.items?.length ? oc.items.map((it) => oc.from + it.frame) : [oc.from]) {
        const start = sceneStart + moment / fps - lead;
        const offset = Math.max(0, -start);
        cues.push({bus: 'effects', file, start: Math.max(0, start), duration: mediaDuration(file) - offset, offset, gain: () => soundVolume});
      }
    }
  }
  if (project.music?.file) {
    const {volume = 0.25, volumeUnderSpeech = 0.07, ramp = DUCK_RAMP} = project.music;
    const speech = joinSpeech([...narrated, ...timeline.clipSpeech], fps);
    const gain = (s: number) => Math.max(0, Math.min(1, s / 1.5, (length - s) / 2)) * duckedVolume(s * fps, speech, fps, volume, volumeUnderSpeech, ramp);
    const file = publicPath(root, project.music.file);
    const repeat = mediaDuration(file);
    if (repeat > 0) for (let start = 0; start < length; start += repeat) cues.push({bus: 'music', file, start, duration: Math.min(repeat, length - start), gain});
  }
  return cues.sort((a, b) => a.start - b.start);
}

/** Whether anything in the project should make a sound. */
export const makesSound = (root: string, project: Project, timeline: Timeline): boolean =>
  timeline.scenes.some((sc) => sc.narration) || soundsOf(root, project, timeline, []).length > 0;

export async function mixAudio(root: string, project: Project, timeline: Timeline, output: string, opts: MixOptions = {}): Promise<MixResult> {
  const [firstFrame, endFrame] = opts.range ?? [0, timeline.total];
  const begin = at(firstFrame / timeline.fps);
  const end = at(endFrame / timeline.fps);
  const cues = soundsOf(root, project, timeline, placeVoices(root, timeline, opts.translation)).filter(
    (c) => at(c.start) < end && at(c.start + c.duration) > begin,
  );
  const open = new Map<Cue, Reader>();
  const premix = output.replace(/\.\w+$/, '.premix.flac');
  const writer = new Writer(premix);
  const stems = BUSES.map((b) => (opts.stemsDir ? new Writer(path.join(opts.stemsDir, `${b}.flac`)) : null));

  try {
    for (let from = begin; from < end; from += WINDOW) {
      const to = Math.min(end, from + WINDOW);
      const buses = BUSES.map(() => new Float32Array((to - from) * CHANNELS));
      for (const cue of cues) {
        const a = Math.max(from, at(cue.start));
        const b = Math.min(to, at(cue.start + cue.duration));
        if (a >= b) continue;
        const reader = open.get(cue) ?? new Reader(cue, Math.max(0, a / SAMPLE_RATE - cue.start));
        open.set(cue, reader);
        addWithGain(buses[BUSES.indexOf(cue.bus)], a - from, await reader.read(b - a), a, cue);
        if (b < to || b === at(cue.start + cue.duration)) {
          reader.close();
          open.delete(cue);
        }
      }
      const sum = new Float32Array(buses[0].length);
      for (const bus of buses) for (let i = 0; i < sum.length; i++) sum[i] += bus[i] * HEADROOM;
      if (opts.range) fadeOut(sum, from, end);
      await writer.write(sum);
      for (const [i, stem] of stems.entries()) await stem?.write(buses[i]);
    }
  } finally {
    for (const reader of open.values()) reader.close();
  }
  await writer.close();
  for (const stem of stems) await stem?.close();

  if (!normalize(premix, output, project)) console.log('⚠ the mix is practically silent: it was not normalized');
  fs.rmSync(premix, {force: true});
  return {file: output, seconds: (end - begin) / SAMPLE_RATE, loudness: measureLoudness(output), stems: stems.flatMap((s) => (s ? [s.file] : []))};
}

/** An excerpt does not end in the middle of the music at full volume. */
function fadeOut(samples: Float32Array, position: number, end: number): void {
  const length = at(0.3);
  for (let i = 0; i < samples.length; i++) samples[i] *= Math.min(1, (end - position - Math.floor(i / CHANNELS)) / length);
}

async function main(): Promise<void> {
  setupConsole();
  const {values: a} = cli(HELP, {lang: {type: 'string'}, stems: {type: 'boolean'}, output: {type: 'string'}});
  const root = projectRoot();
  const project = readProject(root);
  const timeline = computeTimeline(project);
  const name = [safeName(project.title || 'video').toLowerCase(), editName(root)].filter(Boolean).join('-');
  const folder = path.join(root, 'output', 'audio');
  const translation = a.lang ? readTranslation(root, a.lang) : undefined;
  const base = path.join(folder, a.lang ? `${name}.${a.lang}` : name);
  const result = await mixAudio(root, project, timeline, `${base}.flac`, {translation, stemsDir: a.stems ? path.join(folder, 'stems') : undefined});
  let file = result.file;
  const wanted = a.output ? path.resolve(a.output) : a.lang ? `${base}.m4a` : file;
  if (wanted !== file) {
    const {ffmpeg} = requireFfmpeg();
    fs.mkdirSync(path.dirname(wanted), {recursive: true});
    run([ffmpeg, '-v', 'error', '-y', '-i', file, ...(wanted.endsWith('.m4a') ? ['-c:a', 'aac', '-b:a', '256k'] : []), wanted]);
    fs.rmSync(file);
    file = wanted;
  }
  const {integrated, truePeak} = result.loudness;
  console.log(`DONE: ${path.relative(root, file)} (${mmss(result.seconds)}, ${integrated} LUFS, true peak ${truePeak} dBTP)`);
  for (const stem of result.stems) console.log(`  ${path.relative(root, stem)}`);
}

if (isMain(import.meta.url)) main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
