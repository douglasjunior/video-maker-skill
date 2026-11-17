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
  fail,
  hashOf,
  importOptional,
  isMain,
  mediaDuration,
  projectLanguage,
  projectRoot,
  publicPath,
  pyFixed,
  pyRound,
  pythonCommand,
  readEnv,
  readProject,
  requireFfmpeg,
  safeName,
  saveProject,
  setupConsole,
} from './common';
import {alignText, extractTarBz2, loadSherpa, transcribe} from './transcribe';

const HELP = `usage: generate_narration.ts [-h] [--scenes [SCENES ...]] [--force] [--estimate]
                             [--engine {elevenlabs,chatterbox,piper}] [--voice VOICE] [--model MODEL]
                             [--reference REFERENCE] [--exaggeration EXAGGERATION] [--download]
                             [--cfg CFG] [--language LANGUAGE]

Generates the scenes' narration (text in project.json → audio + timing of each word).

Engines (project.json → "narration": {"engine": ...}):
  elevenlabs  most natural synthetic voice. Key in .env (ELEVENLABS_API_KEY). with-timestamps endpoint,
              with previous_text/next_text so the intonation carries over between scenes.
  chatterbox  local and free (Resemble AI, MIT). Optional Python extra: Python 3.9+ and
              pip install chatterbox-tts (tools/chatterbox_worker.py; another Python can be set with
              VIDEO_MAKER_CHATTERBOX_PYTHON). Sentence by sentence, optional reference voice (cloning)
              and word timings via Whisper (transcribe.ts: transformers.js, sherpa-onnx fallback).
  piper       lightweight alternative: local, free, fast even on a weak CPU, more "robotic" voice.
              npm packages sherpa-onnx-node + phonemizer (installed only with --download). Default voice
              by language: en_US-lessac-medium (en), pt_BR-faber-medium (pt) (~60 MB).
  own         you record it: use transcribe.ts --scene ID --audio file

Language: project.json "narration.language" (ISO 639-1, default "en"). Passed to Chatterbox (language_id)
and to the transcription that times the words; picks Piper's default voice. ElevenLabs multilingual
models handle any language — pick a voice that speaks it.

Choosing the engine: the project's "narration.engine" applies to all scenes; a scene can have its own
("narration": {"text": "...", "engine": "chatterbox"}). --engine/--voice/--reference on the command line
apply to this run and are saved on the generated scenes.

Only regenerates scenes whose text/voice changed (hash). Re-reads project.json before saving.

Usage:
  npx tsx tools/generate_narration.ts --estimate            # characters, minutes and credits
  npx tsx tools/generate_narration.ts                       # generates what changed
  npx tsx tools/generate_narration.ts --scenes assembly test --force
  npx tsx tools/generate_narration.ts --engine chatterbox --reference narration/my_voice.wav

options:
  -h, --help            show this help message and exit
  --scenes [SCENES ...]
                        scene ids (default: all with text)
  --force               regenerates even without changes
  --estimate            only computes characters/minutes/credits
  --engine {elevenlabs,chatterbox,piper}
                        overrides project.narration.engine
  --voice VOICE         ElevenLabs voice id (overrides project/.env)
  --model MODEL         ElevenLabs model (default eleven_multilingual_v2)
  --reference REFERENCE
                        Chatterbox: reference audio in public/ (10–20 s of the voice to imitate)
  --exaggeration EXAGGERATION
                        Chatterbox: expressiveness 0.25–1 (default 0.5)
  --download            authorizes downloading the models/packages (Piper ~60 MB, Chatterbox ~3 GB,
                        Whisper for the timings) the first time — only after the user agrees
  --cfg CFG             Chatterbox: pace/adherence 0.2–0.8 (default 0.5)
  --language LANGUAGE   ISO 639-1 code (default: project.json narration.language or "en")
`;

const API = 'https://api.elevenlabs.io/v1';
const DEFAULT_MODEL = 'eleven_multilingual_v2';
const CREDITS_PER_CHARACTER: Record<string, number> = {eleven_multilingual_v2: 1.0, eleven_v3: 1.0, eleven_flash_v2_5: 0.5, eleven_turbo_v2_5: 0.5};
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

async function elevenlabs(key: string, voice: string, model: string, text: string, previous: string | null, following: string | null, settings: any): Promise<[Buffer, Word[]]> {
  const body: any = {text, model_id: model};
  if (previous) body.previous_text = previous.slice(-500);
  if (following) body.next_text = following.slice(0, 500);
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
      if (attempt < 4) {
        await sleep(2 ** attempt * 1000);
        continue;
      }
      const cause = (e as any)?.cause?.message || (e as Error).message;
      throw new APIError(`no connection to ElevenLabs: ${cause}`);
    }
    if (res.ok) {
      const resp: any = await res.json();
      const audio = Buffer.from(resp.audio_base64, 'base64');
      return [audio, wordsFromAlignment(resp.alignment || resp.normalized_alignment || {})];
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
    if (code === 401) throw new APIError('401 — ElevenLabs key is invalid or lacks text-to-speech permission. Check ELEVENLABS_API_KEY in .env.');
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
  };
  requireFfmpeg();

  const root = projectRoot();
  const env = readEnv(root);
  let project = readProject(root) as any;
  const glob = project.narration || {};
  const language = a.language || projectLanguage(root);

  /** Engine/voice of the scene: --engine/--voice on the command line > scene narration > project narration. */
  const configFor = (c: any): any => {
    const n = c.narration || {};
    const engine = a.engine || n.engine || glob.engine || 'elevenlabs';
    const cfg: any = {engine};
    if (engine === 'none' || engine === 'own') return cfg;
    const pick = (key: string, def: any) => (key in n ? n[key] : key in glob ? glob[key] : def);
    if (engine === 'elevenlabs') {
      cfg.voice = a.voice || n.voice || glob.voice || env.ELEVENLABS_VOICE || '';
      cfg.model = a.model || n.model || glob.model || DEFAULT_MODEL;
      cfg.settings = n.settings || glob.settings || null;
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

  const scenes: any[] = project.scenes || [];
  const texts: string[] = scenes.map((c) => String(c.narration?.text || '').trim());
  const pending: [number, string, any][] = [];
  const skipped: string[] = [];
  scenes.forEach((c, i) => {
    if (!texts[i] || (a.scenes && a.scenes.length && !a.scenes.includes(c.id))) return;
    const cfg = configFor(c);
    if (cfg.engine === 'none' || cfg.engine === 'own') {
      skipped.push(c.id);
      return;
    }
    const h = hashOf(texts[i], cfg);
    const narr = c.narration || {};
    const f = narr.file;
    const exists = !!f && fs.existsSync(path.join(root, 'public', f)) && fs.statSync(path.join(root, 'public', f)).isFile();
    if (a.force || narr.hash !== h || !exists) pending.push([i, h, cfg]);
  });

  const totalChars = pending.reduce((s, [i]) => s + texts[i].length, 0);
  const minutes = totalChars / 15 / 60;
  if (skipped.length) console.log(`Own voice (not generated here — use transcribe.ts --scene ID --audio FILE): ${skipped.join(', ')}`);
  if (a.estimate || !pending.length) {
    const everything = texts.reduce((s, t) => s + t.length, 0);
    console.log(`Scenes to generate: ${pending.length} of ${texts.filter(Boolean).length} with text`);
    console.log(`Characters: ${totalChars} (whole project: ${everything}) ≈ ${pyFixed(minutes, 1)} min of speech`);
    const el = pending.filter(([, , cfg]) => cfg.engine === 'elevenlabs');
    if (el.length) {
      const cred = el.reduce((s, [i, , cfg]) => s + texts[i].length * (CREDITS_PER_CHARACTER[cfg.model] ?? 1.0), 0);
      console.log(`ElevenLabs: ≈ ${pyFixed(cred, 0)} credits (Free plan: 10k/month, no commercial use; Starter: 30k/month)`);
    }
    const pp = pending.filter(([, , cfg]) => cfg.engine === 'piper');
    if (pp.length) console.log(`Piper (local, free, fast on CPU): ${pp.reduce((s, [i]) => s + texts[i].length, 0)} characters`);
    const cb = pending.filter(([, , cfg]) => cfg.engine === 'chatterbox');
    if (cb.length) {
      console.log(`Chatterbox (local, free): ${cb.reduce((s, [i]) => s + texts[i].length, 0)} characters — on CPU it takes ~3–6× the speech duration`);
    }
    if (!pending.length && !a.estimate) console.log('Nothing changed — no narration to generate.');
    return;
  }

  const key = env.ELEVENLABS_API_KEY || '';
  if (pending.some(([, , cfg]) => cfg.engine === 'elevenlabs')) {
    if (!key) {
      fail('ELEVENLABS_API_KEY not configured. Copy .env.example to .env and paste your key ' +
        '(elevenlabs.io → Settings → API Keys). Or use --engine chatterbox (local, free).', 2);
    }
    if (pending.some(([, , cfg]) => cfg.engine === 'elevenlabs' && !cfg.voice)) {
      fail('missing voice id: set "narration.voice" in project.json or ELEVENLABS_VOICE in .env', 2);
    }
  }

  const folder = path.join(root, 'public', 'narration');
  fs.mkdirSync(folder, {recursive: true});
  const generated = new Map<string, any>();
  let failures = 0;
  const chatterbox = new ChatterboxWorker(a.download);
  try {
    for (const [i, h, cfg] of pending) {
      const c = scenes[i];
      const text = texts[i];
      console.log(`> ${c.id}: ${text.length} characters`);
      const base = safeName(c.id);
      let destination: string;
      let words: Word[];
      try {
        if (cfg.engine === 'elevenlabs') {
          const previous = texts.slice(0, i).reverse().find(Boolean) || null;
          const following = texts.slice(i + 1).find(Boolean) || null;
          const [audio, w] = await elevenlabs(key, cfg.voice, cfg.model, text, previous, following, cfg.settings);
          words = w;
          destination = path.join(folder, `${base}.mp3`);
          const tmp = path.join(folder, `${base}.partial.mp3`);
          fs.writeFileSync(tmp, audio);
          fs.renameSync(tmp, destination);
        } else if (cfg.engine === 'piper') {
          destination = path.join(folder, `${base}.wav`);
          const tmp = path.join(folder, `${base}.partial.wav`);
          words = await piper(text, tmp, cfg.voice, cfg.speed, a.download);
          fs.renameSync(tmp, destination);
        } else {
          destination = path.join(folder, `${base}.wav`);
          const tmp = path.join(folder, `${base}.partial.wav`);
          const ref = cfg.reference ? publicPath(root, cfg.reference) : null;
          await chatterbox.generate({
            sentences: sentences(text),
            out: tmp,
            reference: ref,
            exaggeration: Number(cfg.exaggeration),
            cfg: Number(cfg.cfg),
            language: cfg.language,
          });
          fs.renameSync(tmp, destination);
          words = alignText((await transcribe(destination, language, null, 'auto', false, a.download)).words, text);
        }
      } catch (e) {
        if (e instanceof PendingDownload) askAuthorization([e]);
        if (e instanceof APIError) {
          console.log(`  ERROR: ${e.message}`);
          failures++;
          if (e.message.includes('401')) break;
          continue;
        }
        if (e instanceof MissingEngine) {
          fail(`Chatterbox not installed (${e.message}). Alternatives in docs/alternatives.md (Narration): ElevenLabs, Chatterbox, ` +
            "Piper or your own voice — install only with the user's authorization.", 2);
        }
        throw e;
      }
      const dur = mediaDuration(destination);
      // removes old files with another extension
      for (const old of fs.readdirSync(folder)) {
        const p = path.join(folder, old);
        if (p !== destination && path.parse(old).name === base && ['.mp3', '.wav', '.m4a'].includes(path.extname(old))) fs.unlinkSync(p);
      }
      const g: any = {file: `narration/${path.basename(destination)}`, duration: pyRound(dur, 3), words, hash: h, generatedText: text, _text: text};
      // what came from the command line is saved on the scene (otherwise the next run would go back to the project default)
      const cli: [string, unknown][] = [['engine', a.engine], ['voice', a.voice], ['model', a.model], ['reference', a.reference], ['exaggeration', a.exaggeration], ['cfg', a.cfg]];
      for (const [k, value] of cli) if (value !== null) g[k] = value;
      generated.set(c.id, g);
      console.log(`  ok: ${pyFixed(dur, 1)}s, ${words.length} words`);
    }
  } finally {
    chatterbox.close();
  }

  if (generated.size) {
    project = readProject(root) as any; // re-read: it may have been edited while generating
    for (const c of project.scenes || []) {
      const g = generated.get(c.id);
      if (!g) continue;
      const narr = (c.narration = c.narration || {});
      if (String(narr.text || '').trim() !== g._text) {
        console.log(`  ⚠ ${c.id}: the text changed during generation — run again for this scene`);
        continue;
      }
      for (const [k, val] of Object.entries(g)) if (!k.startsWith('_')) narr[k] = val;
    }
    saveProject(root, project);
  }
  console.log(`Generated: ${generated.size}  Failures: ${failures}`);
  if (failures) process.exit(1);
}

if (isMain(import.meta.url)) {
  main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
}
