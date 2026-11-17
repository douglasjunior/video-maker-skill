#!/usr/bin/env node
// Generates synthetic clips that mimic phone videos, to test the installation.
// Node built-ins only (runs before any npm install).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const HELP = `Generates synthetic clips that mimic phone videos, to test the installation.

  IMG_0001.MOV  HEVC 60 fps with VARIABLE frame rate, 20 s: 8 s still (workbench) + 12 s with motion
  IMG_0002.MOV  HEVC vertical: recorded sideways with a 90° rotation metadata tag
  IMG_0003.MOV  HEVC 10-bit HDR HLG (BT.2020), 8 s
  IMG_0004.MP4  "talking-head video" (optional): image + speech with pauses and a repeated sentence.
                Needs --person-video (any video with people) and an English text-to-speech voice:
                the piper binary with --piper-voice path/en_US-*.onnx, or else the system voice
                (macOS say, espeak-ng, Windows SAPI). Without them, it is skipped.

Usage: node generate_test_clips.mjs DESTINATION_FOLDER [--person-video X] [--piper-voice Y.onnx]

positional arguments:
  destination

options:
  -h, --help            show this help message and exit
  --person-video PERSON_VIDEO
  --piper-voice PIPER_VOICE`;

const LINES = [
  ["Hey everyone! Today I'm going to show you the UPS I built for the routers here at home.", 1.6],
  ['The battery I used is twelve volts and seven.', 1.3],
  ['The battery I used is twelve volts and seven amp hours.', 2.2],
  ['Um...', 0.9],
  ['It lasts about four hours without power, with both routers on.', 1.8],
  ['At the end of the video I show the full test.', 0.8],
];

const WINDOWS = process.platform === 'win32';

function which(name) {
  const exts = WINDOWS ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')] : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch { /* not here */ }
    }
  }
  return null;
}

const FFMPEG = which('ffmpeg');

function ff(...args) {
  if (!FFMPEG) {
    console.error('ffmpeg not found');
    process.exit(1);
  }
  const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-nostdin', ...args],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error((r.stderr || r.error?.message || 'ffmpeg failed').slice(-1500));
}

/** Text-to-speech engine: returns {name, ext?, synth(text, outPath)} or null. Output is converted to a uniform WAV. */
function ttsEngine(piperVoice, tmp) {
  const engines = [];
  if (piperVoice) {
    const piper = which('piper');
    if (piper) {
      engines.push({ name: 'piper', synth: (text, out) => spawnSync(piper, ['-m', piperVoice, '-f', out], { input: text, encoding: 'utf8' }) });
    } else {
      console.log('– piper binary not found on PATH; trying the system voice instead');
    }
  }
  const say = process.platform === 'darwin' && which('say');
  if (say) {
    engines.push({ name: 'say', ext: '.aiff', synth: (text, out) => spawnSync(say, ['-v', 'Samantha', '-o', out, text], { encoding: 'utf8' }),
      fallback: (text, out) => spawnSync(say, ['-o', out, text], { encoding: 'utf8' }) });
  }
  const espeak = which('espeak-ng') || which('espeak');
  if (espeak) engines.push({ name: path.basename(espeak), synth: (text, out) => spawnSync(espeak, ['-v', 'en-us', '-w', out, text], { encoding: 'utf8' }) });
  if (WINDOWS) {
    const ps = which('powershell') || which('pwsh');
    if (ps) {
      engines.push({ name: 'Windows SAPI', synth: (text, out) => {
        const q = (s) => `'${s.replace(/'/g, "''")}'`;
        const script = 'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; '
          + `$s.SetOutputToWaveFile(${q(out)}); $s.Speak(${q(text)}); $s.Dispose()`;
        return spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' });
      } });
    }
  }
  for (const e of engines) {
    // probe once so a broken engine falls through to the next one
    const probe = path.join(tmp, `probe${e.ext || '.wav'}`);
    let r = e.synth('Test.', probe);
    if ((r.status !== 0 || !fs.existsSync(probe)) && e.fallback) {
      r = e.fallback('Test.', probe);
      if (r.status === 0 && fs.existsSync(probe)) e.synth = e.fallback;
    }
    if (r.status === 0 && fs.existsSync(probe) && fs.statSync(probe).size > 0) return e;
    console.log(`– ${e.name} failed: ${(r.stderr || r.error?.message || '').slice(-300)}`);
  }
  return null;
}

function main() {
  let parsed;
  try {
    parsed = parseArgs({
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        'person-video': { type: 'string' },
        'piper-voice': { type: 'string' },
      },
    });
  } catch (e) {
    console.error(`error: ${e.message}\n(see --help)`);
    process.exit(2);
  }
  const a = parsed.values;
  if (a.help) {
    console.log(HELP);
    return;
  }
  if (parsed.positionals.length !== 1) {
    console.error('error: expected exactly one argument: destination\n(see --help)');
    process.exit(2);
  }
  const d = path.resolve(parsed.positionals[0]);
  fs.mkdirSync(d, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'video-maker-clips-'));
  try {
    // 1) still (workbench with sensor noise) + motion; 60 fps → VFR (drops frames irregularly)
    ff('-f', 'lavfi', '-i', 'color=c=0x6b5b45:s=1920x1080:r=60:d=8,'
      + 'drawbox=x=520:y=380:w=520:h=300:color=0x202020:t=fill,drawbox=x=1150:y=430:w=260:h=180:color=0x1f6f43:t=fill,'
      + 'drawbox=x=300:y=700:w=1300:h=40:color=0xc8743a:t=fill,noise=alls=6:allf=t',
    '-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=60:d=12',
    '-f', 'lavfi', '-i', 'anoisesrc=color=brown:amplitude=0.04:d=20:sample_rate=48000',
    '-filter_complex', "[0:v][1:v]concat=n=2:v=1[v];[v]select='not(eq(mod(n\\,7)\\,3))*not(eq(mod(n\\,11)\\,5))'[vv]",
    '-map', '[vv]', '-map', '2:a', '-fps_mode', 'vfr', '-c:v', 'libx265', '-preset', 'ultrafast', '-crf', '26', '-tag:v', 'hvc1',
    '-c:a', 'aac', '-metadata', 'creation_time=2026-11-10T10:00:00Z', path.join(d, 'IMG_0001.MOV'));
    console.log('ok IMG_0001.MOV (HEVC 60 fps VFR)');

    // 2) vertical: sideways image + rotation in the metadata (the way the iPhone records)
    ff('-f', 'lavfi', '-i', 'testsrc=s=1920x1080:r=30:d=12',
      '-f', 'lavfi', '-i', 'sine=f=220:d=12:sample_rate=48000',
      '-vf', "drawtext=text='UP':x=w-tw-60:y=(h-th)/2:fontsize=120:fontcolor=white:box=1:boxcolor=black,format=yuv420p",
      '-c:v', 'libx265', '-preset', 'ultrafast', '-crf', '26', '-tag:v', 'hvc1', '-c:a', 'aac', '-shortest',
      '-metadata', 'creation_time=2026-11-10T10:05:00Z', path.join(tmp, 'sideways.mov'));
    ff('-display_rotation:v:0', '90', '-i', path.join(tmp, 'sideways.mov'), '-c', 'copy', '-tag:v', 'hvc1',
      '-metadata', 'creation_time=2026-11-10T10:05:00Z', path.join(d, 'IMG_0002.MOV'));
    console.log('ok IMG_0002.MOV (vertical via rotation metadata)');

    // 3) HDR HLG 10-bit
    try {
      ff('-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=8',
        '-vf', 'zscale=tin=bt709:t=arib-std-b67:pin=bt709:p=bt2020:min=bt709:m=bt2020nc:r=tv,format=yuv420p10le',
        '-c:v', 'libx265', '-preset', 'ultrafast', '-crf', '24', '-tag:v', 'hvc1',
        '-x265-params', 'colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc',
        '-color_primaries', 'bt2020', '-color_trc', 'arib-std-b67', '-colorspace', 'bt2020nc',
        '-metadata', 'creation_time=2026-11-10T10:10:00Z', path.join(d, 'IMG_0003.MOV'));
      console.log('ok IMG_0003.MOV (HDR HLG)');
    } catch (e) {
      const lines = String(e.message || '').trim().split('\n');
      console.log(`– HDR skipped (ffmpeg without zscale?): ${lines[lines.length - 1] || ''}`);
    }

    // 4) talking-head video
    if (!a['person-video']) {
      console.log('– talking-head video skipped (needs --person-video)');
      return;
    }
    const tts = ttsEngine(a['piper-voice'], tmp);
    if (!tts) {
      console.log('– no text-to-speech available (piper with --piper-voice, macOS say, espeak-ng or Windows SAPI); talking-head video skipped');
      return;
    }
    const parts = [];
    for (let i = 0; i < LINES.length; i++) {
      const [sentence, pause] = LINES[i];
      const raw = path.join(tmp, `r${i}${tts.ext || '.wav'}`);
      const r = tts.synth(sentence, raw);
      if (r.status !== 0 || !fs.existsSync(raw)) {
        console.log(`– ${tts.name} failed; talking-head video skipped:`, (r.stderr || r.error?.message || '').slice(-300));
        return;
      }
      const w = path.join(tmp, `f${i}.wav`);
      ff('-i', raw, '-ar', '22050', '-ac', '1', '-c:a', 'pcm_s16le', w);
      const s = path.join(tmp, `s${i}.wav`);
      ff('-f', 'lavfi', '-i', `anoisesrc=color=pink:amplitude=0.002:d=${pause}:sample_rate=22050`, '-ac', '1', '-c:a', 'pcm_s16le', s);
      parts.push(w, s);
    }
    const concatList = path.join(tmp, 'list.txt');
    fs.writeFileSync(concatList, parts.map((p) => `file '${p.split(path.sep).join('/')}'\n`).join(''), 'utf8');
    ff('-f', 'concat', '-safe', '0', '-i', concatList, '-ar', '48000', '-ac', '1', path.join(tmp, 'speech.wav'));
    ff('-stream_loop', '-1', '-i', a['person-video'], '-i', path.join(tmp, 'speech.wav'), '-map', '0:v', '-map', '1:a', '-shortest',
      '-vf', 'scale=1280:960:flags=bicubic,fps=30,format=yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
      '-c:a', 'aac', '-metadata', 'creation_time=2026-11-10T10:15:00Z', path.join(d, 'IMG_0004.MP4'));
    console.log(`ok IMG_0004.MP4 (talking head, with pauses and a repeated sentence — voice: ${tts.name})`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main();
