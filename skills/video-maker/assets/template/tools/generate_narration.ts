/**
 * Generates the scenes' narration (text in project.json → audio + timing of each word).
 * (CLI help below lists the engines.)
 */
import {spawn} from 'node:child_process';
import type {ChildProcess} from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {
  MODELS_DIR,
  PendingDownload,
  askAuthorization,
  download as downloadFile,
  elevenLabsKey,
  fail,
  freeFile,
  hashOf,
  importOptional,
  isMain,
  mediaDuration,
  narrationFolder,
  numArg,
  projectLanguage,
  projectRoot,
  publicPath,
  pyFixed,
  pyRound,
  pythonCommand,
  readEnv,
  readJson,
  readProject,
  requireFfmpeg,
  safeName,
  saveJson,
  saveProject,
  setupConsole,
} from './common';
import {computeTimeline} from '../src/timeline';
import {alignText, extractTarBz2, loadSherpa, transcribe} from './transcribe';
import {type Translation, readTranslation, saveTranslation, translationFile} from './translation';

const HELP = `usage: generate_narration.ts [-h] [--edit FILE] [--lang LANG] [--scenes [SCENES ...]] [--force] [--estimate]
                             [--takes N] [--pick N] [--engine {elevenlabs,chatterbox,piper}] [--voice VOICE]
                             [--model MODEL] [--reference REFERENCE] [--exaggeration EXAGGERATION] [--cfg CFG]
                             [--language LANGUAGE] [--download]

Generates the scenes' narration (text in project.json → audio + timing of each word).

Engines (project.json → "narration": {"engine": ...}):
  elevenlabs  the most natural voice, and the only paid one. Key: system keychain, or .env (docs/narration.md).
  chatterbox  local and free (Resemble AI, MIT). Optional Python extra: Python 3.9+ and
              pip install chatterbox-tts (tools/chatterbox_worker.py; another Python can be set with
              VIDEO_MAKER_CHATTERBOX_PYTHON). Sentence by sentence, optional reference voice (cloning)
              and word timings via Whisper (transcribe.ts: transformers.js, sherpa-onnx fallback).
  piper       lightweight alternative: local, free, fast even on a weak CPU, more "robotic" voice.
              npm packages sherpa-onnx-node + phonemizer (installed only with --download). Default voice
              by language: en_US-lessac-medium (en), pt_BR-faber-medium (pt) (~60 MB).
  own         a recorded voice: use transcribe.ts --scene ID --audio file

Choosing the engine: the project's "narration.engine" applies to all scenes; a scene can have its own
("narration": {"text": "...", "engine": "chatterbox"}). --engine/--voice/--reference on the command line
apply to this run and are saved on the generated scenes.

Pronunciation: "narration": {"pronunciation": {"SQLite": "S Q Lite"}} changes only what the voice reads.
Captions, on-screen text and word anchors keep the written form.

Only scenes whose text or voice changed are generated. Audio is never replaced or deleted: each generation is a new
file in public/narration/, and a sentence that was already generated (in any edit) is used again for free.

Usage:
  node --import tsx tools/generate_narration.ts --estimate            # characters, minutes and credits
  node --import tsx tools/generate_narration.ts                       # generates what changed
  node --import tsx tools/generate_narration.ts --scenes hook --takes 3   # three takes, to listen and choose
  node --import tsx tools/generate_narration.ts --scenes hook --pick 2    # keeps the second one
  node --import tsx tools/generate_narration.ts --lang es             # dub: creates translations/es.json, then narrates it
  node --import tsx tools/generate_narration.ts --edit shorts/battery.json

options:
  -h, --help            show this help message and exit
  --edit FILE           edit to work on: project.json (default) or shorts/NAME.json
  --lang LANG           narrates translations/LANG.json instead of the original text
  --scenes [SCENES ...]
                        scene ids (default: all with text)
  --force               regenerates even without changes
  --estimate            only computes characters/minutes/credits
  --takes N             generates N takes of each scene (each one is charged); the first is used
  --pick N              uses take N of the scenes given in --scenes, with the settings it was generated with
  --engine {elevenlabs,chatterbox,piper}
                        overrides project.narration.engine
  --voice VOICE         ElevenLabs voice id (overrides project/.env)
  --model MODEL         ElevenLabs model (default eleven_v4)
  --reference REFERENCE
                        Chatterbox: reference audio in public/ (10–20 s of the voice to imitate)
  --exaggeration EXAGGERATION
                        Chatterbox: expressiveness 0.25–1 (default 0.5)
  --cfg CFG             Chatterbox: pace/adherence 0.2–0.8 (default 0.5)
  --language LANGUAGE   ISO 639-1 code (default: project.json narration.language or "en")
  --download            authorizes downloading the models/packages (Piper ~60 MB, Chatterbox ~3 GB,
                        Whisper for the timings) the first time — only after the user agrees
`;

const API = 'https://api.elevenlabs.io/v1';
const DEFAULT_MODEL = 'eleven_v4';
/** Credits per character through the API (elevenlabs.io/docs/overview/models); the real cost is printed after each request. */
const creditsPerCharacter = (model: string) => (/flash|turbo|conversational/.test(model) ? 0.5 : 1);
/** Models that accept the neighboring sentences as context. v3 rejects them and the docs do not list them for v4. */
const acceptsContext = (model: string) => /multilingual_v2|flash|turbo_v2/.test(model);
/** multilingual_v2 detects the language by itself and refuses the parameter. */
const acceptsLanguage = (model: string) => !/multilingual_v2/.test(model);
/** Above this, a take tends to drift in tone and sound metallic. */
const LONG_TEXT = 500;
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

type Word = {t: string; s: number; e: number};

class APIError extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ ElevenLabs

/** Per-character alignment → per-word timings (start of the 1st character, end of the last). */
function wordsFromAlignment(al: any): Word[] {
  const chars: string[] = al?.characters || [];
  const starts: number[] = al?.character_start_times_seconds || [];
  const ends: number[] = al?.character_end_times_seconds || [];
  const words: Word[] = [];
  let current: Word | null = null;
  const n = Math.min(chars.length, starts.length, ends.length);
  for (let i = 0; i < n; i++) {
    const c = chars[i];
    if (/^\s+$/.test(c)) {
      if (current) words.push(current);
      current = null;
      continue;
    }
    if (current === null) current = {t: c, s: Number(starts[i]), e: Number(ends[i])};
    else {
      current.t += c;
      current.e = Number(ends[i]);
    }
  }
  if (current) words.push(current);
  return words.map((w) => ({t: w.t, s: pyRound(w.s, 3), e: pyRound(w.e, 3)}));
}

/** Failures from before the request left: safe to try again without paying twice. */
const NOT_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

type ElevenLabsJob = {key: string; voice: string; model: string; text: string; previous: string | null; following: string | null; language?: string; settings: any};
type Speech = {audio: Buffer; words: Word[]; credits: number};

async function elevenlabs({key, voice, model, text, previous, following, language, settings}: ElevenLabsJob): Promise<Speech> {
  const body: any = {text, model_id: model};
  if (acceptsContext(model)) {
    if (previous) body.previous_text = previous.slice(-500);
    if (following) body.next_text = following.slice(0, 500);
  }
  if (language) body.language_code = language;
  if (settings) body.voice_settings = settings;
  const url = `${API}/text-to-speech/${encodeURIComponent(voice)}/with-timestamps?output_format=mp3_44100_128`;
  const data = JSON.stringify(body);
  for (let attempt = 0; attempt < 5; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        body: data,
        headers: {'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'application/json'},
        signal: AbortSignal.timeout(180_000),
      });
    } catch (e) {
      const {code, message} = (e as any)?.cause ?? e;
      if (!NOT_SENT.has(code)) throw new APIError(`the connection was lost after the request was sent (${message}). It may have been charged: check the usage page before trying again`);
      if (attempt < 4) {
        await sleep(2 ** attempt * 1000);
        continue;
      }
      throw new APIError(`no connection to ElevenLabs: ${message}`);
    }
    if (res.ok) {
      const resp: any = await res.json();
      return {
        audio: Buffer.from(resp.audio_base64, 'base64'),
        words: wordsFromAlignment(resp.alignment || resp.normalized_alignment || {}),
        credits: Number(res.headers.get('character-cost')) || text.length * creditsPerCharacter(model),
      };
    }
    let detail = '';
    try {
      const errBody: any = JSON.parse(await res.text());
      const d = errBody?.detail ?? errBody;
      detail = d && typeof d === 'object' && !Array.isArray(d) ? d.message : String(d);
    } catch {
      /* no detail */
    }
    const code = res.status;
    if (code === 401) throw new APIError('401 — ElevenLabs key is invalid or lacks text-to-speech permission. Check the key in the system keychain or in .env.');
    if (code === 429) {
      const wait = parseFloat(res.headers.get('Retry-After') || '') || 2 ** attempt * 3;
      console.log(`  429 — usage/concurrency limit (${detail || 'too many requests'}). Waiting ${pyFixed(wait, 0)}s…`);
      await sleep(Math.min(wait, 60) * 1000);
      continue;
    }
    if (code === 400 || code === 422) throw new APIError(`${code} — request rejected: ${detail || 'check the voice id and the model'}`);
    if (code === 404) throw new APIError(`404 — voice '${voice}' not found. Copy the voice_id from elevenlabs.io (Voices).`);
    if (code >= 500 && attempt < 4) {
      await sleep(2 ** attempt * 1000);
      continue;
    }
    throw new APIError(`${code} — ${detail || res.statusText}`);
  }
  throw new APIError('429 — persistent usage limit. Try again later or check your credits.');
}

// ------------------------------------------------------------------ pronunciation

/** Text as the voice should read it: whole words of the map are replaced, the rest is untouched. */
export function spokenText(text: string, pronunciation: Record<string, string> | undefined): string {
  const written = Object.keys(pronunciation ?? {}).sort((a, b) => b.length - a.length);
  if (!written.length) return text;
  const escaped = written.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${escaped.join('|')})(?![\\p{L}\\p{N}])`, 'gu'), (w) => pronunciation![w]);
}

// ------------------------------------------------------------------ sentences

function sentences(text: string): string[] {
  const parts = text.trim().split(/(?<=[.!?…])\s+/);
  const out: string[] = [];
  for (const p of parts) {
    if (p.length > 280) {
      // sentence too long: split at commas
      out.push(...p.split(/(?<=[,;:])\s+/).map((x) => x.trim()).filter(Boolean));
    } else if (p) {
      out.push(p);
    }
  }
  return out;
}

// ------------------------------------------------------------------ Chatterbox (optional Python worker)

class MissingEngine extends Error {}

/** Keeps one Python process with the model loaded for the whole run (one JSON job per line). */
class ChatterboxWorker {
  private proc: ChildProcess | null = null;
  private answers: string[] = [];
  private waiting: ((line: string | null) => void) | null = null;
  private exited = false;

  constructor(private download: boolean) {}

  private start(): void {
    const custom = process.env.VIDEO_MAKER_CHATTERBOX_PYTHON;
    const cmd = custom ? [custom] : pythonCommand();
    if (!cmd) throw new MissingEngine('Python 3.9+ not found — Chatterbox runs in Python (pip install chatterbox-tts)');
    const env: NodeJS.ProcessEnv = {...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1'};
    // without authorization, never downloads: uses only what is already cached
    if (!this.download) env.HF_HUB_OFFLINE = '1';
    const proc = spawn(cmd[0], [...cmd.slice(1), path.join(THIS_DIR, 'chatterbox_worker.py'), ...(this.download ? ['--download'] : [])], {
      stdio: ['pipe', 'pipe', 'inherit'],
      env,
      windowsHide: true,
    });
    proc.on('error', () => this.onExit());
    proc.on('close', () => this.onExit());
    readline.createInterface({input: proc.stdout!}).on('line', (line) => {
      if (!line.trim().startsWith('{')) return;
      if (this.waiting) {
        const w = this.waiting;
        this.waiting = null;
        w(line);
      } else this.answers.push(line);
    });
    this.proc = proc;
  }

  private onExit(): void {
    this.exited = true;
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w(null);
    }
  }

  async generate(job: object): Promise<void> {
    if (!this.proc) this.start();
    if (this.exited) throw new Error('the Chatterbox worker stopped (see the messages above)');
    this.proc!.stdin!.write(JSON.stringify(job) + '\n');
    const line =
      this.answers.shift() ??
      (await new Promise<string | null>((resolve) => {
        if (this.exited) resolve(null);
        else this.waiting = resolve;
      }));
    if (line === null) throw new MissingEngine('the Python worker could not start or stopped (check the Python command and chatterbox-tts)');
    const r = JSON.parse(line);
    if (r.ok) return;
    if (r.kind === 'import') throw new MissingEngine(r.error);
    if (r.kind === 'pending') {
      throw new PendingDownload('Chatterbox Multilingual models (Resemble AI, MIT)', '~3 GB', 'huggingface.co (ResembleAI/chatterbox)', 'HuggingFace cache (~/.cache/huggingface)');
    }
    throw new Error(`Chatterbox: ${r.error}`);
  }

  close(): void {
    if (this.proc && !this.exited) this.proc.stdin!.end();
  }
}

// ------------------------------------------------------------------ Piper (lightweight alternative, CPU)

const PHONEMIZER_PACKAGE = 'phonemizer';
const PHONEMIZER_VERSION = '1.2.1';
// Voice names look like <locale>-<speaker>-<quality>, e.g. en_US-lessac-medium.
// sherpa-onnx's GitHub mirror of the Piper voices (rhasspy/piper-voices) ships the model ready for sherpa-onnx
// (metadata + tokens.txt).
const PIPER_URL_GH = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-piper-{name}.tar.bz2';
const PIPER_VOICE_RE = /^[a-z]{2,3}_[A-Z]{2}-[A-Za-z0-9_]+-(x_low|low|medium|high)$/;
// Default Piper voice per language; other languages fall back to English (set "narration.voice" to a
// Piper voice of that language, see huggingface.co/rhasspy/piper-voices).
const PIPER_DEFAULT_VOICES: Record<string, string> = {en: 'en_US-lessac-medium', pt: 'pt_BR-faber-medium'};

function piperDefaultVoice(language: string): string {
  return PIPER_DEFAULT_VOICES[(language || '').toLowerCase()] || PIPER_DEFAULT_VOICES.en;
}

function piperFiles(name: string) {
  const folder = path.join(MODELS_DIR, 'piper');
  return {
    folder,
    onnx: path.join(folder, `${name}.onnx`),
    json: path.join(folder, `${name}.onnx.json`),
    tokens: path.join(folder, `${name}.tokens.txt`),
    card: path.join(folder, `${name}.MODEL_CARD`),
  };
}

function piperVoicePresent(name: string): boolean {
  const f = piperFiles(name);
  return [f.onnx, f.json, f.tokens].every((p) => fs.existsSync(p));
}

/** Downloads the voice (sherpa-onnx GitHub mirror) into MODELS_DIR/piper. */
async function downloadPiperVoice(name: string): Promise<void> {
  const f = piperFiles(name);
  fs.mkdirSync(f.folder, {recursive: true});
  const archive = path.join(f.folder, `${name}.tar.bz2`);
  const tmp = path.join(f.folder, `.extract-${name}`);
  await downloadFile(PIPER_URL_GH.replace('{name}', name), archive, `Piper voice ${name}`);
  try {
    const dir = `vits-piper-${name}`;
    const want = [`${dir}/${name}.onnx`, `${dir}/${name}.onnx.json`, `${dir}/tokens.txt`, `${dir}/MODEL_CARD`];
    extractTarBz2(archive, tmp, want);
    const moves: [string, string][] = [
      [`${name}.onnx`, f.onnx],
      [`${name}.onnx.json`, f.json],
      ['tokens.txt', f.tokens],
      ['MODEL_CARD', f.card],
    ];
    for (const [src, dest] of moves) {
      const p = path.join(tmp, dir, src);
      if (fs.existsSync(p)) fs.renameSync(p, dest);
    }
    if (!piperVoicePresent(name)) throw new Error(`incomplete Piper voice archive: ${name}`);
  } finally {
    fs.rmSync(archive, {force: true});
    fs.rmSync(tmp, {recursive: true, force: true});
  }
}

type PiperEngine = {tts: any; api: any; phonemize: (t: string, lang?: string) => Promise<string[]>; espeakVoice: string; symbols: Set<string>};
const piperCache = new Map<string, PiperEngine>();

async function loadPiper(voice: string, download: boolean): Promise<PiperEngine> {
  const cached = piperCache.get(voice);
  if (cached) return cached;
  // everything that is missing is listed at once (packages + voice)
  const pending: PendingDownload[] = [];
  let api: any = null;
  let ph: any = null;
  try {
    api = await loadSherpa(download, 'Piper narration');
  } catch (e) {
    if (!(e instanceof PendingDownload)) throw e;
    pending.push(e);
  }
  try {
    ph = await importOptional(PHONEMIZER_PACKAGE, PHONEMIZER_VERSION, '~3 MB', 'Piper narration: espeak-ng phonemes', download);
  } catch (e) {
    if (!(e instanceof PendingDownload)) throw e;
    pending.push(e);
  }
  if (!piperVoicePresent(voice)) {
    if (download) await downloadPiperVoice(voice);
    else pending.push(new PendingDownload(`Piper voice ${voice} (see the license in the MODEL_CARD)`, '~60 MB', 'github.com/k2-fsa/sherpa-onnx (releases, mirror of rhasspy/piper-voices)', piperFiles(voice).folder));
  }
  if (pending.length) askAuthorization(pending);

  const f = piperFiles(voice);
  const meta = JSON.parse(fs.readFileSync(f.json, 'utf-8'));
  const espeakVoice: string = meta?.espeak?.voice || voice.split('-')[0].toLowerCase().replace('_', '-');
  const symbols = new Set<string>();
  for (const line of fs.readFileSync(f.tokens, 'utf-8').split(/\r?\n/)) {
    const m = /^(.+) (\d+)$/.exec(line) || /^( ) (\d+)$/.exec(line);
    if (m) symbols.add(m[1]);
  }
  const tts = new api.OfflineTts({
    model: {vits: {model: f.onnx, tokens: f.tokens}, numThreads: Math.max(1, Math.min(4, os.cpus().length || 2)), debug: 0},
    maxNumSentences: 1,
  });
  const phonemize = ph.phonemize || ph.default?.phonemize;
  const engine = {tts, api, phonemize, espeakVoice, symbols};
  piperCache.set(voice, engine);
  return engine;
}

/**
 * Text → Piper phonemes (espeak-ng, like piper-phonemize). The phonemizer drops punctuation, so the
 * sentence is phonemized clause by clause and the clause punctuation is put back (it shapes the prosody).
 */
async function piperPhonemes(engine: PiperEngine, sentence: string): Promise<number[]> {
  let out = '';
  for (const part of sentence.split(/(?<=[,;:])\s+/)) {
    const m = /([,;:.!?…])["'”’)\]]*$/.exec(part);
    const punct = m ? (m[1] === '…' ? '.' : m[1]) : '';
    const clauses = await engine.phonemize(part, engine.espeakVoice);
    const phon = clauses.join(' ').trim();
    if (!phon) continue;
    out += phon + punct + ' ';
  }
  return Array.from(out.trim())
    .filter((c) => engine.symbols.has(c))
    .map((c) => c.codePointAt(0)!);
}

function writeWav16(file: string, rate: number, parts: Float32Array[], pauseSamples: number): void {
  const total = parts.reduce((s, p) => s + p.length, 0) + pauseSamples * Math.max(0, parts.length - 1);
  const buf = Buffer.alloc(44 + total * 2);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + total * 2, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(total * 2, 40);
  let off = 44;
  parts.forEach((p, k) => {
    for (let i = 0; i < p.length; i++) {
      const v = Math.max(-1, Math.min(1, p[i]));
      buf.writeInt16LE(Math.round(v * 32767), off);
      off += 2;
    }
    if (k < parts.length - 1) off += pauseSamples * 2; // silence (already zero)
  });
  fs.writeFileSync(file, buf);
}

/** Generates sentence by sentence (0.3 s pause) and returns word timings estimated per sentence (±0.15 s). */
async function piper(text: string, destination: string, voice: string, speed: number, download: boolean): Promise<Word[]> {
  const engine = await loadPiper(voice, download);
  const chunks: Float32Array[] = [];
  const words: Word[] = [];
  let t = 0;
  let rate = 22050;
  const pause = 0.3;
  for (const s of sentences(text)) {
    const cps = await piperPhonemes(engine, s);
    if (!cps.length) continue;
    const audio = engine.tts.generate({
      text: s,
      sid: 0,
      speed: Math.max(0.5, speed),
      generationConfig: new engine.api.GenerationConfig({phonemeCodepoints: [cps], sid: 0, speed: Math.max(0.5, speed)}),
    });
    if (!audio?.samples?.length) throw new Error(`Piper generated no audio for: ${s.slice(0, 80)}`);
    rate = audio.sampleRate;
    const samples = Float32Array.from(audio.samples as Float32Array);
    const dur = samples.length / rate;
    const ws = s.split(/\s+/).filter(Boolean);
    const weights = ws.map((x) => x.length + 1);
    const tot = weights.reduce((a, b) => a + b, 0) || 1;
    const speechStart = t + 0.06;
    const speechEnd = t + dur - 0.08;
    let acc = speechStart;
    ws.forEach((x, k) => {
      const d = ((speechEnd - speechStart) * weights[k]) / tot;
      words.push({t: x, s: pyRound(acc, 3), e: pyRound(acc + d - 0.02, 3)});
      acc += d;
    });
    chunks.push(samples);
    t += dur + pause;
  }
  if (!chunks.length) throw new Error('Piper: nothing to say (empty text after phonemization)');
  // joins with silence between sentences
  writeWav16(destination, rate, chunks, Math.floor(rate * pause));
  return words;
}

// ------------------------------------------------------------------ main

function usageError(msg: string): never {
  process.stderr.write(HELP.split('\n\n')[0] + `\ngenerate_narration.ts: error: ${msg}\n`);
  process.exit(2);
}

function num(name: string, v: string | undefined): number | null {
  if (v === undefined) return null;
  if (!/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(v)) usageError(`argument --${name}: invalid float value: '${v}'`);
  return parseFloat(v);
}

/** --scenes takes any number of values (argparse nargs="*"): pull them out before parseArgs. */
function splitScenes(argv: string[]): {rest: string[]; scenes: string[] | null} {
  const rest: string[] = [];
  let scenes: string[] | null = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--scenes') {
      scenes = scenes || [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('-')) scenes.push(argv[++i]);
    } else if (argv[i].startsWith('--scenes=')) {
      scenes = [...(scenes || []), argv[i].slice('--scenes='.length)];
    } else rest.push(argv[i]);
  }
  return {rest, scenes};
}

async function main(): Promise<void> {
  setupConsole();
  const {rest, scenes: sceneArgs} = splitScenes(process.argv.slice(2));
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      options: {
        help: {type: 'boolean', short: 'h'},
        force: {type: 'boolean', default: false},
        estimate: {type: 'boolean', default: false},
        engine: {type: 'string'},
        voice: {type: 'string'},
        model: {type: 'string'},
        reference: {type: 'string'},
        exaggeration: {type: 'string'},
        download: {type: 'boolean', default: false},
        cfg: {type: 'string'},
        language: {type: 'string'},
        lang: {type: 'string'},
        takes: {type: 'string'},
        pick: {type: 'string'},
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
  if (v.engine !== undefined && !['elevenlabs', 'chatterbox', 'piper'].includes(v.engine)) {
    usageError(`argument --engine: invalid choice: '${v.engine}' (choose from 'elevenlabs', 'chatterbox', 'piper')`);
  }
  const a = {
    scenes: sceneArgs,
    force: !!v.force,
    estimate: !!v.estimate,
    engine: v.engine ?? null,
    voice: v.voice ?? null,
    model: v.model ?? null,
    reference: v.reference ?? null,
    exaggeration: num('exaggeration', v.exaggeration),
    download: !!v.download,
    cfg: num('cfg', v.cfg),
    language: v.language ?? null,
    lang: v.lang ?? null,
    takes: numArg(v.takes, 1, '--takes', true),
    pick: v.pick === undefined ? null : numArg(v.pick, 1, '--pick', true),
  };
  if (a.takes < 1 || a.takes > 5) usageError('argument --takes: from 1 to 5');
  requireFfmpeg();

  const root = projectRoot();
  const env = readEnv(root);
  const project = readProject(root) as any;
  if (a.lang) updateTranslation(root, project, a.lang);
  const translation = a.lang ? readTranslation(root, a.lang) : null;
  const glob = {...project.narration, ...(translation && {pronunciation: undefined, ...translation.narration})};
  const spoken = (text: string) => spokenText(text, glob.pronunciation);

  /** Narrations of this run: the scenes of the edit, or their translation. */
  const lines: Line[] = (project.scenes || []).map((c: any) => {
    const original = c.narration || {};
    const narr = translation ? {voice: original.voice, model: original.model, settings: original.settings, ...translation.scenes[c.id]} : original;
    return {id: c.id, narr, text: String(narr.text || '').trim()};
  });
  const chosen = (line: Line) => !a.scenes?.length || a.scenes.includes(line.id);
  const unknown = (a.scenes ?? []).filter((id) => !lines.some((l) => l.id === id));
  if (unknown.length) fail(`no such scene: ${unknown.join(', ')}`);

  const folder = narrationFolder(root, a.lang);
  const inPublic = (file: string) => path.relative(path.join(root, 'public'), file).split(path.sep).join('/');
  const exists = (file?: string) => !!file && fs.existsSync(path.join(root, 'public', file));
  const takes = readTakes(root);
  const takesOf = (id: string) => takes.filter((t) => t.scene === id && path.posix.dirname(t.file) === inPublic(folder));

  /** Engine/voice of the scene: command line > scene narration > project narration. */
  const configFor = (n: any): any => {
    const inherited = translation && ['own', 'none'].includes(glob.engine) ? undefined : glob.engine; // a recorded voice does not speak the translation
    const engine = a.engine || n.engine || inherited || 'elevenlabs';
    const cfg: any = {engine};
    if (engine === 'none' || engine === 'own') return cfg;
    const pick = (key: string, def: any) => n[key] ?? glob[key] ?? def;
    const language = a.language || n.language || translation?.language || projectLanguage(root);
    if (engine === 'elevenlabs') {
      cfg.voice = a.voice || n.voice || glob.voice || env.ELEVENLABS_VOICE || '';
      cfg.model = a.model || n.model || glob.model || DEFAULT_MODEL;
      cfg.settings = pick('settings', null);
      if (acceptsLanguage(cfg.model)) cfg.language = language.split('-')[0];
    } else if (engine === 'piper') {
      const voice = a.voice || n.voice || glob.voice || '';
      // the voice may be an ElevenLabs id from the project: only accept Piper-style names
      cfg.voice = PIPER_VOICE_RE.test(voice) ? voice : piperDefaultVoice(language);
      cfg.speed = Number(pick('speed', 1.0));
    } else {
      cfg.reference = a.reference || n.reference || glob.reference || null;
      cfg.exaggeration = a.exaggeration !== null ? a.exaggeration : pick('exaggeration', 0.5);
      cfg.cfg = a.cfg !== null ? a.cfg : pick('cfg', 0.5);
      cfg.language = language;
    }
    return cfg;
  };

  if (a.pick !== null) {
    if (!a.scenes?.length) fail('--pick needs --scenes: which scene uses this take?', 2);
    for (const line of lines.filter(chosen)) {
      const mine = takesOf(line.id);
      const take = mine.find((t) => t.take === a.pick);
      if (!take) fail(`${line.id}: there is no take ${a.pick} (${mine.length ? `there are: ${mine.map((t) => t.take).join(', ')}` : 'generate them with --takes N'})`);
      if (take.generatedText !== line.text) fail(`${line.id}: take ${a.pick} says another text: "${take.generatedText}"`);
      // the scene keeps the settings of the take: otherwise the next run would generate it again with those of the project
      const current = configFor(line.narr);
      const different = Object.entries(take.config).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(current[key]));
      saveNarration(root, a.lang, line.id, {...narrationOf(take), ...Object.fromEntries(different)});
      console.log(`  ${line.id}: take ${a.pick} (${pyFixed(take.duration, 1)}s)`);
    }
    return;
  }

  const jobs: Job[] = [];
  const skipped: string[] = [];
  for (const line of lines) {
    if (!line.text || !chosen(line)) continue;
    const cfg = configFor(line.narr);
    if (cfg.engine === 'none' || cfg.engine === 'own') {
      skipped.push(line.id);
      continue;
    }
    const read = spoken(line.text);
    const hash = read === line.text ? hashOf(line.text, cfg) : hashOf(line.text, cfg, read);
    if (a.force || a.takes > 1 || line.narr.hash !== hash || !exists(line.narr.file)) jobs.push({line, hash, cfg, read});
  }
  const alreadyGenerated = (job: Job): Take | undefined => (a.force || a.takes > 1 ? undefined : takes.find((t) => t.hash === job.hash && t.generatedText === job.line.text));
  const paid = jobs.filter((j) => !alreadyGenerated(j));

  const characters = (list: Job[]) => list.reduce((s, j) => s + j.read.length, 0) * a.takes;
  const by = (engine: string) => paid.filter((j) => j.cfg.engine === engine);
  if (skipped.length) console.log(`Own voice (not generated here — use transcribe.ts --scene ID --audio FILE): ${skipped.join(', ')}`);
  for (const {line, read} of paid) {
    if (read.length > LONG_TEXT) console.log(`⚠ ${line.id}: ${read.length} characters in one take. Long takes drift and sound metallic: split it into scenes of up to ~350.`);
  }
  if (a.estimate || !jobs.length) {
    console.log(`Scenes to generate: ${paid.length} of ${lines.filter((l) => l.text).length} with text${jobs.length > paid.length ? ` (+${jobs.length - paid.length} already generated, free)` : ''}`);
    console.log(`Characters: ${characters(paid)} ≈ ${pyFixed(characters(paid) / 15 / 60, 1)} min of speech`);
    if (by('elevenlabs').length) {
      const credits = by('elevenlabs').reduce((s, j) => s + j.read.length * creditsPerCharacter(j.cfg.model), 0) * a.takes;
      console.log(`ElevenLabs: ≈ ${pyFixed(credits, 0)} credits (plans and commercial use: docs/narration.md)`);
    }
    if (by('piper').length) console.log(`Piper (local, free, fast on CPU): ${characters(by('piper'))} characters`);
    if (by('chatterbox').length) console.log(`Chatterbox (local, free): ${characters(by('chatterbox'))} characters — on CPU it takes ~3–6× the speech duration`);
    if (!jobs.length && !a.estimate) console.log('Nothing changed — no narration to generate.');
    return;
  }

  let key = '';
  if (by('elevenlabs').length) {
    key = elevenLabsKey(env);
    if (!key) {
      fail('no ElevenLabs key: save it in the system keychain or in .env (docs/narration.md shows how; it is never typed in the chat). ' +
        'Or use --engine chatterbox (local, free).', 2);
    }
    if (by('elevenlabs').some((j) => !j.cfg.voice)) fail('missing voice id: set "narration.voice" in project.json or ELEVENLABS_VOICE in .env', 2);
  }

  let generated = 0;
  let failures = 0;
  let credits = 0;
  const chatterbox = new ChatterboxWorker(a.download);

  /** Generates one take of a sentence, in a file of its own. */
  const speak = async ({line, hash, cfg, read}: Job): Promise<Take> => {
    const file = freeFile(folder, safeName(line.id), cfg.engine === 'elevenlabs' ? '.mp3' : '.wav');
    const tmp = file.replace(/(\.\w+)$/, '.partial$1');
    let words: Word[];
    if (cfg.engine === 'elevenlabs') {
      const i = lines.indexOf(line);
      const previous = lines.slice(0, i).reverse().find((l) => l.text)?.text ?? null;
      const following = lines.slice(i + 1).find((l) => l.text)?.text ?? null;
      const speech = await elevenlabs({key, ...cfg, text: read, previous: previous && spoken(previous), following: following && spoken(following)});
      credits += speech.credits;
      words = speech.words;
      fs.writeFileSync(tmp, speech.audio);
    } else if (cfg.engine === 'piper') {
      words = await piper(read, tmp, cfg.voice, cfg.speed, a.download);
    } else {
      const reference = cfg.reference ? publicPath(root, cfg.reference) : null;
      await chatterbox.generate({sentences: sentences(read), out: tmp, reference, exaggeration: Number(cfg.exaggeration), cfg: Number(cfg.cfg), language: cfg.language});
      words = (await transcribe(tmp, cfg.language, null, 'auto', false, a.download, read)).words;
    }
    fs.renameSync(tmp, file);
    const take: Take = {
      scene: line.id,
      take: 1 + Math.max(0, ...takesOf(line.id).map((t) => t.take)),
      file: inPublic(file),
      duration: pyRound(mediaDuration(file), 3),
      // the timings come back for what was read; captions and anchors use what is written
      words: cfg.engine === 'chatterbox' || read !== line.text ? alignText(words, line.text) : words,
      hash,
      generatedText: line.text,
      config: cfg,
    };
    saveJson(file.replace(/\.\w+$/, '.json'), take);
    takes.push(take);
    return take;
  };

  // what came from the command line is saved on the scene (otherwise the next run would go back to the project default)
  const fromCommandLine = Object.fromEntries(
    Object.entries({engine: a.engine, voice: a.voice, model: a.model, reference: a.reference, exaggeration: a.exaggeration, cfg: a.cfg, language: a.language}).filter(([, value]) => value !== null),
  );
  try {
    for (const job of jobs) {
      const {line} = job;
      let take = alreadyGenerated(job);
      if (take) console.log(`> ${line.id}: already generated (public/${take.file})`);
      else {
        console.log(`> ${line.id}: ${job.read.length} characters${a.takes > 1 ? ` × ${a.takes} takes` : ''}`);
        try {
          for (let n = 0; n < a.takes; n++) {
            const made = await speak(job);
            console.log(`  take ${made.take}: ${pyFixed(made.duration, 1)}s, ${made.words.length} words → public/${made.file}`);
            take ??= made;
          }
        } catch (e) {
          if (e instanceof PendingDownload) askAuthorization([e]);
          if (e instanceof APIError) {
            console.log(`  ERROR: ${e.message}`);
            failures++;
            if (e.message.includes('401')) break;
          } else if (e instanceof MissingEngine) {
            fail(`Chatterbox not installed (${e.message}). Alternatives in docs/alternatives.md (Narration): ElevenLabs, Chatterbox, ` +
              "Piper or your own voice — install only with the user's authorization.", 2);
          } else throw e;
        }
      }
      if (!take) continue;
      // one by one: an interrupted run keeps what is done
      saveNarration(root, a.lang, line.id, {...narrationOf(take), ...fromCommandLine});
      generated++;
    }
  } finally {
    chatterbox.close();
  }
  console.log(`Generated: ${generated}  Failures: ${failures}${credits ? `  ElevenLabs credits: ${Math.round(credits)}` : ''}`);
  if (failures) process.exit(1);
}

type Line = {id: string; narr: any; text: string};
type Job = {line: Line; hash: string; cfg: any; read: string};

/** One generated audio. The same data is in a .json next to it. */
type Take = {scene: string; take: number; file: string; duration: number; words: Word[]; hash: string; generatedText: string; config: any};

function readTakes(root: string): Take[] {
  const folder = path.join(root, 'public', 'narration');
  if (!fs.existsSync(folder)) return [];
  const files = (fs.readdirSync(folder, {recursive: true}) as string[]).filter((f) => f.endsWith('.json'));
  const takes = files.map((f) => readJson<Take>(path.join(folder, f))).filter((t) => t.hash && t.config && fs.existsSync(path.join(root, 'public', t.file)));
  return takes.sort((a, b) => a.take - b.take);
}

const narrationOf = ({file, duration, words, hash, generatedText}: Take) => ({file, duration, words, hash, generatedText});

/** Writes a result. The file is read again: it may have been edited while the audio was being generated. */
function saveNarration(root: string, lang: string | null, id: string, result: any): void {
  const translation = lang ? readTranslation(root, lang) : null;
  const project = readProject(root) as any;
  const narr = translation ? translation.scenes[id] : project.scenes.find((c: any) => c.id === id)?.narration;
  if (!narr || String(narr.text || '').trim() !== result.generatedText) {
    console.log(`  ⚠ ${id}: the text changed during generation — run again for this scene`);
    return;
  }
  Object.assign(narr, result);
  if (translation) saveTranslation(root, translation);
  else saveProject(root, project);
}

/** Brings the file to translate up to date with the edit: everything the first time, later the scenes added or rewritten. */
function updateTranslation(root: string, project: any, language: string): void {
  const file = translationFile(root, language);
  const shown = path.relative(root, file);
  const isNew = !fs.existsSync(file);
  const translation: Translation = isNew ? {language, scenes: {}} : readTranslation(root, language);
  const added: string[] = [];
  const rewritten: string[] = [];
  const timeline = computeTimeline(project);
  for (const sc of timeline.scenes) {
    const {id, narration} = sc.scene;
    const source = narration?.text ?? sc.words.map((w) => w.t).join(' ');
    if (!source) continue;
    const old = translation.scenes[id];
    if (!old) added.push(id);
    else if (old.source !== source) rewritten.push(id);
    const room = Math.floor(((sc.frames - (sc.narration?.from ?? 0)) / timeline.fps) * 15);
    translation.scenes[id] = {...(old ?? {text: ''}), source, room};
  }
  saveTranslation(root, translation);
  if (isNew) {
    console.log(`Created ${shown}. Write each "text" in ${language} (adapt, do not translate word by word; "room" is about how many characters fit) and run this again.`);
    process.exit(0);
  }
  if (added.length) console.log(`⚠ New in ${shown}: ${added.join(', ')}. Write their "text" and run this again.`);
  if (rewritten.length) console.log(`⚠ The original changed: ${rewritten.join(', ')}. Review their "text" in ${shown}.`);
}

if (isMain(import.meta.url)) {
  main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
}
