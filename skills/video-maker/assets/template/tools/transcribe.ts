/**
 * Transcribes speech with the timing of each word.
 *
 * Engines:
 *  - transformers (default): @huggingface/transformers (transformers.js) with the onnx-community
 *    whisper-*_timestamped models (exported with cross-attention outputs) → real word timestamps (DTW over the
 *    alignment heads), like faster-whisper's word_timestamps. The word edges are then snapped to the silences
 *    found by ffmpeg's silencedetect (Whisper's DTW tends to start the first word after a pause too early).
 *  - sherpa (fallback): sherpa-onnx-node Whisper + Silero VAD. The published sherpa-onnx Whisper models have no
 *    cross-attention outputs, so each VAD speech chunk is divided among its words proportionally to their
 *    length (~0.2 s accuracy).
 * Neither engine accepts an initial prompt (transformers.js does not implement Whisper prompt_ids), so
 * --verbatim cannot nudge Whisper to keep hesitations as faster-whisper's initial_prompt did.
 */
import {spawnSync} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {
  DEFAULT_LANGUAGE,
  MODELS_DIR,
  PendingDownload,
  askAuthorization,
  download as downloadFile,
  fail,
  findScene,
  freeFile,
  hashOf,
  importOptional,
  isMain,
  mediaDuration,
  narrationFolder,
  normalize,
  projectLanguage,
  projectRoot,
  pyFixed,
  pyRound,
  readProject,
  requireFfmpeg,
  requireInside,
  run,
  safeName,
  saveJson,
  saveProject,
  setupConsole,
} from './common';

const HELP = `usage: transcribe.ts [-h] [--output OUTPUT] [--clip CLIP] [--scene SCENE] [--audio AUDIO]
                     [--language LANGUAGE] [--model MODEL] [--engine {auto,transformers,sherpa,pauses}]
                     [--text TEXT] [--verbatim] [--download]
                     [file]

Transcribes speech with the timing of each word (Whisper, word timestamps).

Usage:
  # (a) narration you recorded separately, attached to a project scene:
  node --import tsx tools/transcribe.ts --scene assembly --audio "C:/Users/me/Recordings/assembly.m4a"
  # (b) talking-head video (me on camera) — writes analysis/transcripts/<clip>.json for cut_speech.ts:
  node --import tsx tools/transcribe.ts --clip clips/IMG_0042.mp4
  # you already know the words (a script that was read, a text the user typed): exact text, and it works
  # without any download, with the timing estimated from the pauses
  node --import tsx tools/transcribe.ts --clip clips/IMG_0042.mp4 --text what-was-said.txt
  # any file:
  node --import tsx tools/transcribe.ts file.wav --output output.json

Engines:
  transformers (default)  npm package @huggingface/transformers (~450 MB with onnxruntime-node, installed in the
                          project only with --download) and Whisper "_timestamped" models from HuggingFace
                          (onnx-community) — real word timestamps.
  sherpa                  alternative when the network blocks HuggingFace: npm package sherpa-onnx-node and
                          Whisper models from GitHub (k2-fsa/sherpa-onnx releases) — word timings estimated
                          (~0.2 s).
auto = transformers, falling back to sherpa if it fails.
Multilingual Whisper models, so any language Whisper supports works (--language, default:
project.json narration.language or "en").
Default model: turbo (= large-v3-turbo, best cost/benefit; on a weak CPU, --model small is ~4× faster).
The first time, the package and the model are only downloaded with --download, after the user authorizes
it (without it: exit code 3 and what is missing).

positional arguments:
  file                  audio or video to transcribe

options:
  -h, --help            show this help message and exit
  --output OUTPUT       output .json file
  --clip CLIP           project clip (e.g. clips/IMG_0042.mp4) → analysis/transcripts/
  --scene SCENE         id of the scene that receives the recorded narration (use with --audio)
  --audio AUDIO         narration file you recorded yourself
  --language LANGUAGE   ISO 639-1 code (default: project.json narration.language or "en")
  --model MODEL         tiny, base, small, medium, turbo (= large-v3-turbo) (sherpa also: large-v3,
                        distil-large-v3…)
  --engine {auto,transformers,sherpa,pauses}
                        pauses: no model, needs the text; what auto does when there is a text and no model
  --text TEXT           the words that are said, word for word, mistakes included: the text itself or a .txt file
                        (with --scene, the text of the scene is already used)
  --verbatim            keeps hesitations (used for talking-head videos)
  --download            authorizes downloading the package/model the first time — only after the user agrees
`;

export const SHERPA_PACKAGE = 'sherpa-onnx-node';
export const SHERPA_VERSION = '2.0.1';
export const SHERPA_SIZE = '~40 MB';
const SHERPA_URL = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/';

export type AsrWord = {t: string; s: number; e: number; p?: number};
export type AsrSegment = {s: number; e: number; text: string; words: AsrWord[]};
export type Transcript = {
  engine: string;
  model: string;
  language: string;
  segments: AsrSegment[];
  file: string;
  duration: number;
  words: AsrWord[];
};

/** Everything an engine still needs to download. */
class MissingModel extends Error {
  pending: PendingDownload[];
  constructor(pending: PendingDownload[]) {
    super(pending.map((p) => p.message).join('; '));
    this.pending = pending;
  }
}

// ------------------------------------------------------------------ sherpa-onnx-node loading

/** Normalizes the module shape (ESM namespace or CommonJS default). */
function sherpaApi(m: any): any {
  return m && m.OfflineRecognizer ? m : m?.default;
}

/** Loads sherpa-onnx-node (installs it only with authorization). */
export async function loadSherpa(download: boolean, feature: string): Promise<any> {
  return sherpaApi(await importOptional(SHERPA_PACKAGE, SHERPA_VERSION, SHERPA_SIZE, feature, download));
}

/**
 * Lists a .tar.bz2 archive (rejecting suspicious entries) and extracts it into `dest` with the system tar.
 * `members`: only these entries (those not in the archive are skipped). Returns the archive listing.
 */
export function extractTarBz2(archive: string, dest: string, members?: string[]): string[] {
  const tar = 'tar'; // bsdtar on Windows 10+ and macOS, GNU tar on Linux: all read .tar.bz2
  const list = run([tar, '-tjf', archive]).stdout.split(/\r?\n/).filter(Boolean);
  for (const name of list) {
    const n = name.replace(/\\/g, '/');
    if (n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').includes('..')) {
      throw new Error(`suspicious file in the archive: ${name}`);
    }
  }
  const verbose = run([tar, '-tvjf', archive]).stdout.split(/\r?\n/);
  if (verbose.some((l) => /^[lh]/.test(l))) throw new Error('suspicious file in the archive: link');
  fs.mkdirSync(dest, {recursive: true});
  const only = members ? members.filter((m) => list.includes(m)) : [];
  if (members && !only.length) throw new Error(`unexpected archive contents: ${path.basename(archive)}`);
  run([tar, '-xjf', archive, '-C', dest, ...only]);
  return list;
}

// ------------------------------------------------------------------ audio

/** Mono 16 kHz float samples of any audio/video file (ffmpeg). */
export function readPcm16k(file: string): Float32Array {
  const {ffmpeg} = requireFfmpeg();
  const r = spawnSync(
    ffmpeg,
    ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', file, '-vn', '-ac', '1', '-ar', '16000', '-f', 'f32le', '-'],
    {maxBuffer: 4 * 1024 * 1024 * 1024, windowsHide: true},
  );
  if (r.status !== 0) throw new Error(`command failed (${r.status}): ffmpeg ...\n${String(r.stderr || '').slice(-1500)}`);
  const buf = r.stdout as Buffer;
  const out = new Float32Array(Math.floor(buf.length / 4));
  for (let i = 0; i < out.length; i++) out[i] = buf.readFloatLE(i * 4);
  return out;
}

// ------------------------------------------------------------------ models

const WHISPER_SIZE: Record<string, string> = {
  tiny: '115 MB',
  base: '210 MB',
  small: '640 MB',
  medium: '1.9 GB',
  turbo: '565 MB',
  'large-v3': '1.1 GB',
  'large-v2': '1.1 GB',
  'large-v1': '1.1 GB',
  'distil-large-v3': '530 MB',
  'distil-large-v3.5': '530 MB',
  'distil-large-v2': '580 MB',
  'tiny.en': '120 MB',
  'base.en': '210 MB',
  'small.en': '640 MB',
  'medium.en': '1.9 GB',
  'distil-small.en': '455 MB',
  'distil-medium.en': '1 GB',
};

/** --model → sherpa-onnx Whisper model name (unknown names fall back to turbo, like the Python tool). */
function whisperName(model?: string | null): string {
  if (!model) return 'turbo';
  const m = model.toLowerCase();
  if (m === 'large-v3-turbo') return 'turbo';
  if (m in WHISPER_SIZE) return m;
  process.stderr.write(`  model ${model} is not available for sherpa-onnx — using turbo\n`);
  return 'turbo';
}

function firstMatch(folder: string, ...suffixes: string[]): string | null {
  const files = fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  for (const s of suffixes) {
    const f = files.find((x) => x.endsWith(s));
    if (f) return path.join(folder, f);
  }
  return null;
}

async function ensureWhisper(name: string): Promise<string> {
  const folderName = `sherpa-onnx-whisper-${name}`;
  const destination = path.join(MODELS_DIR, folderName);
  if (firstMatch(destination, 'tokens.txt')) return destination;
  fs.mkdirSync(MODELS_DIR, {recursive: true});
  const archive = path.join(MODELS_DIR, `${folderName}.tar.bz2`);
  process.stderr.write(`  downloading ${folderName} (first time only)…\n`);
  await downloadFile(SHERPA_URL + `${folderName}.tar.bz2`, archive);
  try {
    extractTarBz2(archive, MODELS_DIR);
  } finally {
    fs.rmSync(archive, {force: true});
  }
  fs.rmSync(path.join(destination, 'test_wavs'), {recursive: true, force: true});
  return destination;
}

async function ensureVad(): Promise<string> {
  const vadFile = path.join(MODELS_DIR, 'silero_vad.onnx');
  if (!fs.existsSync(vadFile)) await downloadFile(SHERPA_URL + 'silero_vad.onnx', vadFile);
  return vadFile;
}

// ------------------------------------------------------------------ engine

async function sherpa(file: string, language: string, model: string | null | undefined, download: boolean): Promise<Omit<Transcript, 'file' | 'duration' | 'words'>> {
  const size = whisperName(model);
  const folder = path.join(MODELS_DIR, `sherpa-onnx-whisper-${size}`);
  const vadFile = path.join(MODELS_DIR, 'silero_vad.onnx');

  // Everything that is missing is listed at once (package + model + VAD).
  const pending: PendingDownload[] = [];
  let api: any = null;
  try {
    api = await loadSherpa(download, 'speech recognition');
  } catch (e) {
    if (!(e instanceof PendingDownload)) throw e;
    pending.push(e);
  }
  if (!download) {
    if (!firstMatch(folder, 'tokens.txt')) {
      pending.push(new PendingDownload(`Whisper model ${size} (sherpa-onnx, MIT/Apache 2.0)`, WHISPER_SIZE[size] || '~600 MB', 'github.com/k2-fsa/sherpa-onnx (releases)', MODELS_DIR));
    }
    if (!fs.existsSync(vadFile)) {
      pending.push(new PendingDownload('model silero_vad.onnx (MIT)', '2 MB', 'github.com/k2-fsa/sherpa-onnx (releases)', MODELS_DIR));
    }
    if (pending.length) throw new MissingModel(pending);
  }
  await ensureWhisper(size);
  await ensureVad();

  const enc = firstMatch(folder, 'encoder.int8.onnx', 'encoder.onnx');
  const dec = firstMatch(folder, 'decoder.int8.onnx', 'decoder.onnx');
  const tok = firstMatch(folder, 'tokens.txt');
  if (!enc || !dec || !tok) throw new Error(`incomplete model folder: ${folder} (delete it and run again with --download)`);
  process.stderr.write(`  sherpa-onnx whisper-${size} (cpu)…\n`);
  const rec = new api.OfflineRecognizer({
    featConfig: {sampleRate: 16000, featureDim: 80},
    modelConfig: {
      whisper: {encoder: enc, decoder: dec, language, task: 'transcribe', enableTokenTimestamps: true},
      tokens: tok,
      numThreads: Math.max(1, os.cpus().length || 2),
      debug: 0,
    },
  });

  const samples = readPcm16k(file);
  const vadConfig = {
    sileroVad: {model: vadFile, threshold: 0.5, minSilenceDuration: 0.3, minSpeechDuration: 0.2, maxSpeechDuration: 20, windowSize: 512},
    sampleRate: 16000,
    numThreads: 1,
    debug: false,
  };
  const vad = new api.Vad(vadConfig, 600);
  const window = vadConfig.sileroVad.windowSize;
  const chunks: [number, Float32Array][] = [];
  const drain = () => {
    while (!vad.isEmpty()) {
      const seg = vad.front(false);
      chunks.push([Number(seg.start), Float32Array.from(seg.samples)]);
      vad.pop();
    }
  };
  for (let i = 0; i < samples.length; i += window) {
    vad.acceptWaveform(samples.subarray(i, Math.min(samples.length, i + window)));
    drain();
  }
  vad.flush();
  drain();

  const segs: AsrSegment[] = [];
  for (const [startSample, sam] of chunks) {
    const t0 = startSample / 16000;
    const dur = sam.length / 16000;
    const st = rec.createStream();
    st.acceptWaveform({samples: sam, sampleRate: 16000});
    rec.decode(st);
    const r = rec.getResult(st);
    const words = tokensToWords(r.tokens || [], r.timestamps || [], dur, r.text || '');
    for (const w of words) {
      w.s = pyRound(w.s + t0, 3);
      w.e = pyRound(w.e + t0, 3);
    }
    if (words.length) segs.push({s: words[0].s, e: words[words.length - 1].e, text: (r.text || '').trim(), words});
  }
  return {engine: 'sherpa-onnx', model: `whisper-${size}`, language, segments: segs};
}

/**
 * BPE tokens (leading space = new word) → words with start/end.
 *
 * If the model returns no per-token times, the words come from the recognized text and the speech chunk
 * (already cut by the VAD) is split proportionally to each word's length — ~0.2 s accuracy.
 */
function tokensToWords(tokens: string[], times: number[], dur: number, text: string): AsrWord[] {
  const hasTime = times.length === tokens.length && tokens.length > 0;
  let words: AsrWord[] = [];
  if (hasTime) {
    tokens.forEach((tk, n) => {
      if (!tk || tk.startsWith('<|')) return;
      const t = Number(times[n]);
      if (tk.startsWith(' ') || !words.length) words.push({t: tk.trim(), s: t, e: t});
      else words[words.length - 1].t += tk;
    });
  } else {
    // text instead of tokens: multi-byte characters may be split across BPE tokens
    words = text.trim().split(/\s+/).filter(Boolean).map((t) => ({t, s: 0, e: 0}));
  }
  // no letter/digit = not speech (Whisper writes e.g. "(" over a non-speech sound)
  words = words.filter((w) => /[\p{L}\p{N}]/u.test(w.t));
  if (!words.length) return [];
  if (!hasTime) {
    const weights = words.map((w) => w.t.length + 2);
    const tot = weights.reduce((a, b) => a + b, 0);
    let acc = 0;
    words.forEach((w, k) => {
      w.s = acc;
      acc += (dur * weights[k]) / tot;
      w.e = acc - 0.02;
    });
  } else {
    words.forEach((w, k) => {
      const nxt = k + 1 < words.length ? words[k + 1].s : dur;
      w.e = Math.max(w.s + 0.08, Math.min(nxt - 0.02, w.s + 0.12 + 0.07 * w.t.length));
    });
  }
  for (const w of words) w.p = hasTime ? 0.9 : 0.7;
  return words;
}

// ------------------------------------------------------------------ transformers.js engine (default)

export const TRANSFORMERS_PACKAGE = '@huggingface/transformers';
export const TRANSFORMERS_VERSION = '4.3.2';
const TRANSFORMERS_SIZE = '~450 MB (with onnxruntime-node)';
// Whisper exported WITH cross-attention outputs (alignment heads) → word timestamps. q8 weights.
const TJ_MODELS: Record<string, [string, string]> = {
  tiny: ['onnx-community/whisper-tiny_timestamped', '41 MB'],
  base: ['onnx-community/whisper-base_timestamped', '77 MB'],
  small: ['onnx-community/whisper-small_timestamped', '250 MB'],
  medium: ['onnx-community/whisper-medium_timestamped', '990 MB'],
  turbo: ['onnx-community/whisper-large-v3-turbo_timestamped', '1.1 GB'],
};
const TJ_DTYPE = {encoder_model: 'q8', decoder_model_merged: 'q8'};
const TJ_FILES = [
  'config.json',
  'generation_config.json',
  'preprocessor_config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/encoder_model_quantized.onnx',
  'onnx/decoder_model_merged_quantized.onnx',
];

function tjName(model?: string | null): string {
  if (!model) return 'turbo';
  const m = model.toLowerCase();
  if (m === 'large-v3-turbo') return 'turbo';
  if (m in TJ_MODELS) return m;
  process.stderr.write(`  model ${model} has no word-timestamp version for transformers.js — using turbo\n`);
  return 'turbo';
}

async function transformersEngine(file: string, language: string, model: string | null | undefined, download: boolean): Promise<Omit<Transcript, 'file' | 'duration' | 'words'>> {
  const name = tjName(model);
  const [repo, size] = TJ_MODELS[name];
  const cacheDir = path.join(MODELS_DIR, 'transformers');
  const folder = path.join(cacheDir, ...repo.split('/'));

  // Everything that is missing is listed at once (package + model).
  const pending: PendingDownload[] = [];
  let tj: any = null;
  try {
    tj = await importOptional(TRANSFORMERS_PACKAGE, TRANSFORMERS_VERSION, TRANSFORMERS_SIZE, 'speech recognition with word timestamps', download);
  } catch (e) {
    if (!(e instanceof PendingDownload)) throw e;
    pending.push(e);
  }
  const missing = TJ_FILES.some((f) => !fs.existsSync(path.join(folder, f)));
  if (!download && missing) {
    pending.push(new PendingDownload(`Whisper model ${name} with word timestamps (${repo}, MIT)`, size, 'huggingface.co (onnx-community)', cacheDir));
  }
  if (pending.length) throw new MissingModel(pending);
  if (!tj.pipeline) tj = tj.default;

  // Models live in MODELS_DIR/transformers/<org>/<model>; remote access only with authorization.
  tj.env.cacheDir = cacheDir;
  tj.env.localModelPath = cacheDir;
  tj.env.allowLocalModels = true;
  tj.env.allowRemoteModels = download;
  let lastPct: Record<string, number> = {};
  const progress = (p: any) => {
    if (p?.status !== 'progress' || !p.total || p.total < 5e6) return;
    const pct = Math.floor(Number(p.progress) || 0);
    if (pct >= (lastPct[p.file] ?? -10) + 10) {
      lastPct[p.file] = pct;
      process.stderr.write(`  downloading ${repo}/${p.file}: ${pct}% of ${(p.total / 1e6).toFixed(1)} MB\n`);
    }
  };
  if (missing) process.stderr.write(`  downloading ${repo} (first time only)…\n`);
  process.stderr.write(`  transformers.js whisper-${name} (cpu)…\n`);
  const asr = await tj.pipeline('automatic-speech-recognition', repo, {
    dtype: TJ_DTYPE,
    device: 'cpu',
    local_files_only: !download,
    progress_callback: missing ? progress : undefined,
  });
  lastPct = {};
  fixTokenTimestamps(asr.model);
  const pcm = readPcm16k(file);
  const dur = pcm.length / 16000;
  const out = await asr(pcm, {language, task: 'transcribe', return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5});
  let words: AsrWord[] = [];
  for (const c of out?.chunks || []) {
    const t = String(c.text || '').trim();
    const [s0, e0] = c.timestamp || [];
    if (!t || !/[\p{L}\p{N}]/u.test(t) || s0 == null) continue; // no letter/digit = not speech
    const s = Math.max(0, Math.min(Number(s0), dur));
    let e = e0 == null ? s + 0.12 + 0.07 * t.length : Number(e0);
    // the last word of a window sometimes gets the window end: cap absurd durations
    e = Math.min(e, dur, s + Math.max(0.8, 0.15 * t.length));
    words.push({t, s, e: Math.max(e, s + 0.05)});
  }
  words = snapToSilences(words, silences(file, -35, 0.15), dur);
  for (const w of words) {
    w.s = pyRound(w.s, 3);
    w.e = pyRound(w.e, 3);
    w.p = 0.9; // transformers.js does not return word probabilities
  }
  // segments: sentence end or pause > 1 s
  const segs: AsrSegment[] = [];
  let cur: AsrWord[] = [];
  words.forEach((w, k) => {
    cur.push(w);
    const nxt = words[k + 1];
    if (!nxt || /[.!?…]$/.test(w.t) || nxt.s - w.e > 1) {
      segs.push({s: cur[0].s, e: cur[cur.length - 1].e, text: cur.map((x) => x.t).join(' '), words: cur});
      cur = [];
    }
  });
  return {engine: 'transformers.js', model: `whisper-${name}`, language, segments: segs};
}

/**
 * transformers.js 4.3.x crops one cross-attention row too many before the DTW (`num_input_ids` instead of
 * `num_input_ids - 1`; the attention row at decoder position p is the one that PREDICTS token p + 1), so every
 * token gets the time of the next one: words came out ~one word late (start ≈ true end). Re-run the extraction
 * with one row less and shift the result one token right.
 */
function fixTokenTimestamps(model: any): void {
  const orig = model?._extract_token_timestamps;
  if (typeof orig !== 'function' || model.__vmFixed) return;
  model.__vmFixed = true;
  model._extract_token_timestamps = function (outputs: any, heads: any, numFrames: any, precision = 0.02, numInputIds = 0) {
    if (!numInputIds) return orig.call(this, outputs, heads, numFrames, precision, numInputIds);
    const t = orig.call(this, outputs, heads, numFrames, precision, numInputIds - 1);
    const [batch, len] = t.dims;
    const d: Float32Array = t.data;
    for (let b = 0; b < batch; b++) {
      const row = d.slice(b * len, (b + 1) * len);
      d.set([0, ...row.subarray(0, len - 1)], b * len);
    }
    return t;
  };
}

/**
 * Whisper's DTW word times stick to the previous word across pauses (the first word after a silence starts
 * when the silence starts); the ends are accurate. Moves word edges out of the silences detected by ffmpeg.
 */
function snapToSilences(words: AsrWord[], sil: [number, number][], dur: number): AsrWord[] {
  words.forEach((w, k) => {
    for (const [a, b0] of sil) {
      const b = Math.min(b0, dur);
      if (b <= w.s || a >= w.e) continue; // no overlap
      if (a <= w.s + 0.05 && b < w.e) w.s = b; // silence covers the start
      else if (b >= w.e - 0.05 && a > w.s) w.e = a; // silence covers the end
      else if (a > w.s && b < w.e) {
        // silence inside the word: the start is the part that is usually wrong → keep the side after it
        if (w.e - b >= 0.04) w.s = b;
        else w.e = a;
      }
    }
    if (w.e - w.s < 0.1) {
      // too short after moving the start: the word lasts until the next silence (or the next word)
      const nextSil = sil.find(([a]) => a > w.s + 0.05);
      const limit = Math.min(nextSil ? nextSil[0] : dur, k + 1 < words.length ? Math.max(words[k + 1].s, w.s + 0.05) : dur);
      w.e = Math.max(w.e, limit);
    }
    w.e = Math.min(Math.max(w.e, w.s + 0.05), dur);
  });
  // second pass: the end often stops where the next word's (early) start was; sound up to a silence that
  // begins shortly after belongs to this word
  words.forEach((w, k) => {
    const nextS = k + 1 < words.length ? words[k + 1].s : dur;
    const s = sil.find(([a]) => a >= w.e && a <= Math.min(w.e + 0.4, nextS));
    if (s) w.e = s[0];
  });
  return words;
}

/** Silences found by ffmpeg's silencedetect: [start, end] pairs in seconds. */
export function silences(file: string, noiseDb = -32, minimum = 0.2): [number, number][] {
  const {ffmpeg} = requireFfmpeg();
  const r = run([ffmpeg, '-hide_banner', '-nostdin', '-i', file, '-vn', '-af', `silencedetect=noise=${noiseDb}dB:d=${minimum}`, '-f', 'null', '-'], {check: false});
  const out: [number, number][] = [];
  let start: number | null = null;
  for (const line of (r.stderr || '').split(/\r?\n/)) {
    let m = /silence_start: (-?[0-9.]+)/.exec(line);
    if (m) start = Math.max(0, parseFloat(m[1]));
    m = /silence_end: ([0-9.]+)/.exec(line);
    if (m && start !== null) {
      out.push([start, parseFloat(m[1])]);
      start = null;
    }
  }
  return out;
}

// ------------------------------------------------------------------ transcribe

/**
 * Transcribes `file`. `verbatim` is accepted for compatibility: neither engine supports Whisper's initial
 * prompt, so hesitations are kept as Whisper outputs them. Missing package/model → asks for authorization
 * (exit 3); auto never falls back to sherpa just because authorization is missing.
 * With `text`, the words are those, and a missing model is not a problem: see fromPauses.
 */
export async function transcribe(
  file: string,
  language: string = DEFAULT_LANGUAGE,
  model: string | null = null,
  engine = 'auto',
  verbatim = false,
  download = false,
  text = '',
): Promise<Transcript> {
  void verbatim;
  let engines: string[];
  if (engine === 'faster-whisper') {
    process.stderr.write('  faster-whisper is no longer available (Node version) — using transformers.js (same word timestamps)\n');
    engines = ['transformers'];
  } else if (engine === 'auto') engines = ['transformers', 'sherpa'];
  else if (engine === 'transformers' || engine === 'sherpa') engines = [engine];
  else if (engine === 'pauses') engines = [];
  else fail(`unknown engine: ${engine} (use auto, transformers, sherpa or pauses)`);
  if (engine === 'pauses' && !text) fail('--engine pauses needs the words that are said (--text)');
  const errors: string[] = [];
  for (const m of engines) {
    try {
      const r = m === 'transformers' ? await transformersEngine(file, language, model, download) : await sherpa(file, language, model, download);
      const heard = r.segments.flatMap((s) => s.words);
      const words = text ? alignText(heard, text) : heard;
      return {...r, file: path.basename(file), duration: pyRound(mediaDuration(file), 3), words};
    } catch (e) {
      if (e instanceof MissingModel) {
        if (text && engine === 'auto') break;
        askAuthorization(e.pending, 'Without any download: node --import tsx tools/transcribe.ts --clip CLIP --text "WHAT IS SAID, WORD FOR WORD" (the user writes or pastes it).');
      }
      const msg = e instanceof Error ? e.message : String(e);
      errors.push(`${m}: ${msg ? msg.split('\n')[0].slice(0, 300) : 'error'}`);
      process.stderr.write(`  ${errors[errors.length - 1]}${m !== engines[engines.length - 1] ? ' — trying the next engine' : ''}\n`);
    }
  }
  if (text && (engine === 'auto' || engine === 'pauses')) return fromPauses(file, language, text);
  fail('could not transcribe.\n  ' + errors.join('\n  ') + '\n  Alternatives: docs/alternatives.md (Transcription) — install only with the user\'s authorization.');
}

/**
 * Timing of known words without any model: the pauses of the recording are matched with the punctuation of the text,
 * and inside each stretch of sound the words share the time by their length.
 */
function fromPauses(file: string, language: string, text: string): Transcript {
  const dur = mediaDuration(file);
  const sentences = text.split(/[.!?…]+(?:\s|$)/).filter((s) => s.trim()).length;
  let stretches: [number, number][] = [];
  for (const noise of [-32, -28, -24]) { // a noisy room needs a higher threshold
    let from = 0;
    stretches = [];
    for (const [a, b] of [...silences(file, noise), [dur, dur] as [number, number]]) {
      if (a - from > 0.08) stretches.push([from, a]);
      from = Math.max(from, Math.min(b, dur));
    }
    if (stretches.length >= sentences / 2) break;
  }
  if (!stretches.length) fail(`no sound in ${path.basename(file)}`);
  console.log(`  timing estimated from ${stretches.length} stretches of speech (no model was used): good for cutting at the pauses; a word may light up a little early or late`);
  if (stretches.length < sentences / 2) console.log('  ⚠ few pauses for so many sentences (noise in the background?): check the captions with care');
  const segments = matchStretches(text, stretches).map(({s, e, words}) => ({s, e, words, text: words.map((w) => w.t).join(' ')}));
  return {engine: 'pauses', model: '', language, segments, file: path.basename(file), duration: pyRound(dur, 3), words: segments.flatMap((x) => x.words)};
}

/** Gives each stretch of sound its words: the split whose lengths and punctuation best fit the recording. */
export function matchStretches(text: string, stretches: [number, number][]): {s: number; e: number; words: AsrWord[]}[] {
  const words = text.split(/\s+/).filter(Boolean);
  const weights = [0];
  for (const w of words) weights.push(weights[weights.length - 1] + normalize(w).length + 1);
  const rate = stretches.reduce((sum, [a, b]) => sum + b - a, 0) / (weights[words.length] || 1); // seconds per letter
  const stops = words.map((w) => (/[.!?…]["'”’)]*$/.test(w) ? 2 : /[,;:–—]$/.test(w) ? 1 : 0));
  /** Cost of words i..j-1 in stretch m: wrong length, full stops without a pause, and a pause where the text has none. */
  const cost = (m: number, i: number, j: number): number => {
    const length = stretches[m][1] - stretches[m][0];
    let c = (length - rate * (weights[j] - weights[i])) ** 2 / (length + 0.2);
    for (let k = i; k < j - 1; k++) if (stops[k] === 2) c += 0.15;
    if (j > i && j < words.length && stops[j - 1] < 2) c += Math.min(1.5, stretches[m + 1] ? stretches[m + 1][0] - stretches[m][1] : 0) * (stops[j - 1] ? 0.1 : 0.5);
    return c;
  };
  // best[m][j]: the first m stretches hold the first j words
  let best = [0, ...new Array(words.length).fill(Infinity)];
  const cameFrom: Int32Array[] = [];
  for (let m = 0; m < stretches.length; m++) {
    const next = new Array(words.length + 1).fill(Infinity);
    const from = new Int32Array(words.length + 1);
    const most = (3 * (stretches[m][1] - stretches[m][0]) + 1.5) / rate; // letters: nobody speaks three times faster than their average
    for (let i = 0; i <= words.length; i++) {
      if (best[i] === Infinity) continue;
      for (let j = i; j <= words.length && (weights[j] - weights[i] <= most || j === i + 1); j++) {
        const total = best[i] + cost(m, i, j);
        if (total < next[j]) {
          next[j] = total;
          from[j] = i;
        }
      }
    }
    best = next;
    cameFrom.push(from);
  }
  const out: {s: number; e: number; words: AsrWord[]}[] = [];
  let end = words.length;
  // a text much longer than the recording does not fit: what is left goes to the last stretch
  if (best[end] === Infinity) while (end > 0 && best[end] === Infinity) end--;
  const extra = words.length - end;
  for (let m = stretches.length - 1; m >= 0; m--) {
    const [s, e] = stretches[m];
    const start = cameFrom[m][end];
    const last = m === stretches.length - 1 ? end + extra : end;
    const said = words.slice(start, last);
    let acc = 0;
    const total = said.reduce((n, w) => n + normalize(w).length + 1, 0) || 1;
    out.unshift({s, e, words: said.map((t) => {
      const from = s + ((e - s) * acc) / total;
      acc += normalize(t).length + 1;
      return {t, s: pyRound(from, 3), e: pyRound(s + ((e - s) * acc) / total, 3)};
    })});
    end = start;
  }
  return out.filter((x) => x.words.length);
}

// ------------------------------------------------------------------ difflib.SequenceMatcher (no junk)

type Block = [number, number, number];

/** Python difflib.SequenceMatcher(a=a, b=b, autojunk=False) — matching blocks and ratio. */
export class SequenceMatcher {
  private b2j = new Map<string, number[]>();
  private blocks: Block[] | null = null;
  constructor(private a: string[], private b: string[]) {
    b.forEach((x, j) => {
      const l = this.b2j.get(x);
      if (l) l.push(j);
      else this.b2j.set(x, [j]);
    });
  }

  private longest(alo: number, ahi: number, blo: number, bhi: number): Block {
    let besti = alo;
    let bestj = blo;
    let bestsize = 0;
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const newj2len = new Map<number, number>();
      for (const j of this.b2j.get(this.a[i]) || []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) || 0) + 1;
        newj2len.set(j, k);
        if (k > bestsize) {
          besti = i - k + 1;
          bestj = j - k + 1;
          bestsize = k;
        }
      }
      j2len = newj2len;
    }
    return [besti, bestj, bestsize];
  }

  getMatchingBlocks(): Block[] {
    if (this.blocks) return this.blocks;
    const la = this.a.length;
    const lb = this.b.length;
    const queue: [number, number, number, number][] = [[0, la, 0, lb]];
    const found: Block[] = [];
    while (queue.length) {
      const [alo, ahi, blo, bhi] = queue.pop()!;
      const [i, j, k] = this.longest(alo, ahi, blo, bhi);
      if (k) {
        found.push([i, j, k]);
        if (alo < i && blo < j) queue.push([alo, i, blo, j]);
        if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
      }
    }
    found.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
    const out: Block[] = [];
    let [i1, j1, k1] = [0, 0, 0];
    for (const [i2, j2, k2] of found) {
      if (i1 + k1 === i2 && j1 + k1 === j2) k1 += k2;
      else {
        if (k1) out.push([i1, j1, k1]);
        [i1, j1, k1] = [i2, j2, k2];
      }
    }
    if (k1) out.push([i1, j1, k1]);
    out.push([la, lb, 0]);
    this.blocks = out;
    return out;
  }

  ratio(): number {
    const matches = this.getMatchingBlocks().reduce((s, b) => s + b[2], 0);
    const total = this.a.length + this.b.length;
    return total ? (2 * matches) / total : 1;
  }
}

// ------------------------------------------------------------------ alignment with the script

/**
 * Gives each word of the SCRIPT the timing of the matching recognized word.
 *
 * Captions use the script's spelling (recognition can get names/numbers wrong); words with no
 * match get a time interpolated from their neighbors, proportional to their length.
 */
export function alignText(asr: AsrWord[], text: string): {t: string; s: number; e: number}[] {
  const target = text.split(/\s+/).filter(Boolean);
  if (!target.length || !asr.length) return [];
  const na = asr.map((w) => normalize(w.t));
  const nt = target.map((w) => normalize(w));
  const times: ([number, number] | null)[] = new Array(target.length).fill(null);
  for (const [a, b, size] of new SequenceMatcher(nt, na).getMatchingBlocks()) {
    for (let k = 0; k < size; k++) {
      const w = asr[b + k];
      times[a + k] = [w.s, w.e];
    }
  }
  // unmatched runs: split the interval between the previous and the next neighbor
  const n = target.length;
  let i = 0;
  while (i < n) {
    if (times[i] !== null) {
      i++;
      continue;
    }
    let j = i;
    while (j < n && times[j] === null) j++;
    const start = i > 0 ? times[i - 1]![1] : asr[0].s;
    let end = j < n ? times[j]![0] : asr[asr.length - 1].e;
    if (end <= start) end = start + 0.15 * (j - i);
    const weights: number[] = [];
    for (let k = i; k < j; k++) weights.push(Math.max(1, target[k].length));
    const tot = weights.reduce((x, y) => x + y, 0);
    let acc = start;
    for (let k = i; k < j; k++) {
      const d = ((end - start) * weights[k - i]) / tot;
      times[k] = [acc, acc + d];
      acc += d;
    }
    i = j;
  }
  return target.map((w, k) => ({t: w, s: pyRound(times[k]![0], 3), e: pyRound(times[k]![1], 3)}));
}

// ------------------------------------------------------------------ CLI

function usageError(msg: string): never {
  process.stderr.write(HELP.split('\n\n')[0] + `\ntranscribe.ts: error: ${msg}\n`);
  process.exit(2);
}

async function main(): Promise<void> {
  setupConsole();
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        help: {type: 'boolean', short: 'h'},
        output: {type: 'string'},
        clip: {type: 'string'},
        scene: {type: 'string'},
        audio: {type: 'string'},
        language: {type: 'string'},
        model: {type: 'string'},
        engine: {type: 'string', default: 'auto'},
        text: {type: 'string'},
        verbatim: {type: 'boolean', default: false},
        download: {type: 'boolean', default: false},
      },
    });
  } catch (e) {
    usageError((e as Error).message);
  }
  const args = parsed.values;
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  if (parsed.positionals.length > 1) usageError(`unrecognized arguments: ${parsed.positionals.slice(1).join(' ')}`);
  if (!['auto', 'transformers', 'sherpa', 'pauses', 'faster-whisper'].includes(args.engine!)) {
    usageError(`argument --engine: invalid choice: '${args.engine}' (choose from 'auto', 'transformers', 'sherpa', 'pauses')`);
  }
  const file = parsed.positionals[0];
  const language = args.language || projectLanguage();
  const model = args.model ?? null;
  const download = !!args.download;
  const known = args.text && fs.existsSync(args.text) ? fs.readFileSync(args.text, 'utf-8').trim() : (args.text ?? '').trim();

  if (args.scene) {
    if (!args.audio) fail('--scene needs --audio with your narration file');
    const root = projectRoot();
    const source = path.resolve(args.audio.replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.existsSync(source) || !fs.statSync(source).isFile()) fail(`audio not found: ${source}`);
    const destination = freeFile(narrationFolder(root), safeName(args.scene), '.wav');
    const inPublic = path.relative(path.join(root, 'public'), destination).split(path.sep).join('/');
    const {ffmpeg} = requireFfmpeg();
    // normalizes loudness (EBU R128) and converts to 48 kHz mono WAV
    run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-y', '-nostdin', '-i', source, '-vn',
      '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-ac', '1', destination]);
    const spoken = known || String((findScene(readProject(root), args.scene) as any).narration?.text ?? '').trim();
    const r = await transcribe(destination, language, model, args.engine, false, download, spoken);
    const project = readProject(root); // re-read now: the project may have changed during the transcription
    const scene = findScene(project, args.scene) as any;
    const narr = (scene.narration = scene.narration || {});
    const words = r.words.map((w) => ({t: w.t, s: w.s, e: w.e}));
    if (known || !spoken) narr.text = words.map((w) => w.t).join(' ');
    narr.generatedText = String(narr.text).trim();
    const st = fs.statSync(destination);
    Object.assign(narr, {
      engine: 'own',
      file: inPublic,
      duration: r.duration,
      words,
      hash: 'own:' + hashOf(st.size, Math.floor(st.mtimeMs / 1000)),
    });
    saveProject(root, project);
    console.log(`Narration for scene ${args.scene}: ${pyFixed(r.duration, 1)}s, ${words.length} words → public/${inPublic}`);
    return;
  }

  if (args.clip) {
    const root = projectRoot();
    const clip = requireInside(path.join(root, 'public', args.clip), path.join(root, 'public'), 'clip');
    const r = await transcribe(clip, language, model, args.engine, true, download, known);
    const output = path.join(root, 'analysis', 'transcripts', `${path.parse(clip).name}.json`);
    saveJson(output, r);
    console.log(`${r.words.length} words, ${r.segments.length} segments → ${path.relative(root, output).split(path.sep).join('/')}`);
    for (const s of r.segments.slice(0, 200)) {
      console.log(`  [${pyFixed(s.s, 2).padStart(7)}–${pyFixed(s.e, 2).padStart(7)}] ${s.text}`);
    }
    return;
  }

  if (!file) {
    process.stdout.write(HELP);
    return;
  }
  const r = await transcribe(path.resolve(file), language, model, args.engine, !!args.verbatim, download, known);
  if (args.output) {
    saveJson(args.output, r);
    console.log(`${r.words.length} words → ${args.output}`);
  } else {
    console.log(JSON.stringify(r, null, 1));
  }
}

if (isMain(import.meta.url)) {
  main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
}
