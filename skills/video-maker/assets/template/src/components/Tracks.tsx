import React from 'react';
import {Sequence} from 'freemotion';
import type {OverlayCalc, Timeline} from '../timeline';

const fileName = (clip: string) => clip.replace(/^.*\//, '');

function overlayName({overlay: o}: OverlayCalc): string {
  if ('text' in o && o.text) return String(o.text).replace(/\*/g, '');
  if (o.type === 'clip' && o.clip) return fileName(o.clip);
  if (o.type === 'animation') return o.name;
  return o.type === 'scene3d' ? o.scene : o.type;
}

/**
 * The bars the Studio shows below the picture. It only knows the sequences that are mounted, so what is inside a scene
 * would appear only while the playhead is in it. Here the whole video is announced from the start; nothing is drawn.
 */
export const Tracks: React.FC<{timeline: Timeline}> = ({timeline}) =>
  timeline.scenes.flatMap((scn) => {
    const bar = (id: string, from: number, frames: number, name: string) => (
      <Sequence key={`${scn.scene.id} ${id}`} from={scn.start + from} durationInFrames={Math.max(1, frames)} name={name} layout="none">
        {null}
      </Sequence>
    );
    return [
      bar('scene', 0, scn.frames, `${scn.index + 1}. ${scn.scene.name}`),
      ...scn.shots.map((s, i) => bar(`shot ${i}`, s.from, s.frames, s.frozen ? 'missing image' : fileName(s.shot.clip ?? 'shot'))),
      ...(scn.narration ? [bar('narration', scn.narration.from, scn.narration.frames, 'narration')] : []),
      ...scn.overlays.map((o) => bar(`overlay ${o.index}`, o.from, o.frames, overlayName(o) + (o.overlay.sound ? ` ♪ ${o.overlay.sound}` : ''))),
    ];
  });
