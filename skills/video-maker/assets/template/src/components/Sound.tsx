import React from 'react';
import {Audio, Sequence, staticFile, useCurrentFrame, useVideoConfig} from 'freemotion';
import {DUCK_RAMP, RISER_LEAD, duckedVolume} from '../timeline';

export const SOUNDS = ['whoosh', 'pop', 'click', 'riser', 'ding', 'swoosh-short'] as const;

/** Short sound effect (library in public/sfx, see public/sfx/LICENSE.md). */
export const Effect: React.FC<{sound: string; from: number; volume?: number}> = ({sound, from, volume = 0.6}) => {
  const {fps} = useVideoConfig();
  // the riser ends ON the animation frame: it starts earlier
  const lead = sound === 'riser' ? Math.round(RISER_LEAD * fps) : 0;
  return (
    <Sequence from={from - lead} durationInFrames={Math.round(3 * fps)} name={sound} track="sound" layout="none">
      <Audio src={staticFile(`sfx/${sound}.wav`)} volume={volume} />
    </Sequence>
  );
};

/** Looping music track that ducks by itself (smooth-ramp ducking) when there is speech. */
export const MusicTrack: React.FC<{file: string; speech: [number, number][]; volume?: number; volumeUnderSpeech?: number; ramp?: number}> = ({
  file,
  speech,
  volume = 0.25,
  volumeUnderSpeech = 0.07,
  ramp = DUCK_RAMP,
}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();
  const fade = Math.min(1, frame / (1.5 * fps), (durationInFrames - frame) / (2 * fps));
  const v = duckedVolume(frame, speech, fps, volume, volumeUnderSpeech, ramp) * Math.max(0, fade);
  return <Audio src={staticFile(file)} loop volume={v} />;
};
