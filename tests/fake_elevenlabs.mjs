// Loaded with NODE_OPTIONS=--import: answers the text-to-speech calls with a tone, so no test spends credits.
import {execFileSync} from 'node:child_process';

const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('https://api.elevenlabs.io/')) return real(url, init);
  const {text} = JSON.parse(init.body);
  const seconds = text.length / 15;
  const audio = execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `sine=f=220:d=${seconds}`, '-f', 'mp3', 'pipe:1']);
  const characters = [...text];
  const at = (i) => (i * seconds) / characters.length;
  return Response.json({
    audio_base64: audio.toString('base64'),
    alignment: {characters, character_start_times_seconds: characters.map((_, i) => at(i)), character_end_times_seconds: characters.map((_, i) => at(i + 1))},
  }, {headers: {'character-cost': String(characters.length)}});
};
