import React from 'react';
import {AbsoluteFill, Sequence} from 'freemotion';
import {Scene} from './Scene';
import {Warnings} from './components/Warnings';
import {MusicTrack} from './components/Sound';
import {Tracks} from './components/Tracks';
import {VisualContext} from './context';
import type {Timeline} from './timeline';
import {colors, scale} from './theme';
import type {Project} from './types';

export const Video: React.FC<{project: Project; timeline: Timeline; noCaptions?: boolean}> = ({project, timeline, noCaptions}) => {
  const {width, height} = project.format;
  const visual = {accent: project.style?.accentColor ?? colors.weld, k: scale(width, height), width, height, vertical: height > width, captionSize: project.style?.captionSize};
  const vars = {'--w': `${width}px`, '--h': `${height}px`} as React.CSSProperties;
  return (
    <VisualContext.Provider value={visual}>
      <AbsoluteFill style={{background: colors.graphite, ...vars}}>
        {timeline.scenes.map((scn) => (
          <Sequence key={scn.scene.id} from={scn.start} durationInFrames={scn.frames}>
            <Scene scn={scn} project={project} noCaptions={noCaptions} />
          </Sequence>
        ))}
        <Tracks timeline={timeline} />
        {project.music?.file ? (
          <Sequence name="music" layout="none">
            <MusicTrack
              file={project.music.file}
              speech={timeline.speech}
              volume={project.music.volume}
              volumeUnderSpeech={project.music.volumeUnderSpeech}
              ramp={project.music.ramp}
            />
          </Sequence>
        ) : null}
        <Warnings title="Project" warnings={timeline.warnings} />
      </AbsoluteFill>
    </VisualContext.Provider>
  );
};
