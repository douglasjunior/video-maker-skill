# Sound

`mix.ts` builds the final sound from the edit and `render.ts` uses it: clips' own sound, narration, effects and music.
Nothing here needs an audio editor. Run `node --import tsx tools/mix.ts` for the audio alone in seconds. It prints the file path, duration, LUFS and true peak.
Use `--stems` for separate files.

## What the mix does by itself

- **Levels each narration take** to the same loudness. Synthetic takes vary by up to 4 dB between generations.
- **Ducks** music and clip sound while someone speaks, and keeps them down in pauses shorter than 2 s, so they don't pump.
- Short fades on every cut of clip sound, so cuts don't click.
- **Normalizes the whole video once**, at the end, to −14 LUFS with true peak −1.5 dBTP (what YouTube plays without turning down).
  Another target: `"loudness": {"target": -16}`. Never normalize scenes one by one, and never normalize silence: it becomes noise.

## Levels to start from

| | `project.json` | Start | When |
|---|---|---|---|
| Music without speech | `music.volume` | 0.2–0.25 | |
| Music under speech | `music.volumeUnderSpeech` | 0.05–0.07 | if someone has to make an effort to understand, halve it |
| Clip sound | `originalAudio`, or `volume` on a shot | 0 | 1 when the sound is the content (engine, click, game, crowd) |
| Clip sound under narration | `originalAudioUnderSpeech` | 0.35 | 0.15 for a game or street; for one case, the `volume` of the shot |
| Effects | `soundVolume` | 0.6 | |

## Music

- It is a bed, not a decoration: instrumental, no sharp melody under speech, tempo close to the pace of the cuts.
- Not everywhere. Talking or natural sound alone is stronger in demonstrations; music fits openings, timelapses and transitions.
- License: YouTube Audio Library, Pixabay Music, Free Music Archive (check each track), or the user's own. Keep the source and the
  license in `LOG.md`. A track that is free on YouTube may be claimed on Instagram or TikTok.
- A track shorter than the video loops. Prefer one with an ending that loops well, or change the track between chapters.

## Effects

`whoosh`, `swoosh-short`, `pop`, `click`, `riser`, `ding` (CC0, in `public/sfx/`). One each 5–10 s at most, and always with
something that moves on screen. The `riser` starts before the element, so that it lands on it. If every title has a sound, none does.
Other sounds: a `.wav` in `public/sfx/`, called by its name. In a video with neither voice nor music, the effects are the soundtrack: a quiet ambience under each
scene (wind, room, space), more of them, and `loudness.target` around −16, because −14 is tiring with effects alone.

## Recorded voice

Quiet room, phone or microphone at a hand's length, airplane mode. `transcribe.ts` normalizes it. Constant noise: record 2 s of
silence and use ffmpeg's `afftdn` on a copy, light (artifacts are worse than a little noise). Echo can't be removed: record again.

## Listening

Check the mix measurements and let the user listen. On an export, `check_video.ts` finds clipping, bursts, length mismatches
and silences. For questions about the mix, send the audio alone (it loads fast on a phone) and ask about a time: "is the voice louder than the music at 1:20?".
